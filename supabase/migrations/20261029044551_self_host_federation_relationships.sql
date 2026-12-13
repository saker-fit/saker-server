-- Disposable-local candidate. CLI-generated forward migration; parent must
-- execute the focused matrix before any acceptance. Not applied by author.
-- No public routes, dispatcher, issuer authority or production activation.
BEGIN;
CREATE ROLE saker_federation_executor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT saker_federation_executor TO authenticator;
GRANT USAGE ON SCHEMA public TO saker_federation_executor;

CREATE TABLE private.saker_federation_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 instance_id uuid,
 canonical_origin text CHECK(canonical_origin ~ '^http://127[.]0[.]0[.]1:5[7-9][0-9]{3}$'),
 enabled boolean NOT NULL DEFAULT false,
 epoch bigint NOT NULL DEFAULT 1 CHECK(epoch>0),
 CHECK(NOT enabled OR(canonical_origin IS NOT NULL AND instance_id IS NOT NULL))
);
INSERT INTO private.saker_federation_settings(singleton)VALUES(true);
CREATE TABLE private.saker_federation_consent (
 actor_id uuid PRIMARY KEY REFERENCES private.saker_publication_actors(actor_id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 card_revision integer NOT NULL CHECK(card_revision>0),
 epoch bigint NOT NULL DEFAULT 1 CHECK(epoch>0)
);
CREATE TABLE private.saker_federation_consent_operations (
 actor_id uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id) ON DELETE CASCADE,
 request_id uuid NOT NULL,
 expected_epoch bigint NOT NULL CHECK(expected_epoch>=0),
 enabled boolean NOT NULL,
 card_revision integer NOT NULL CHECK(card_revision>0),
 outcome jsonb NOT NULL,
 PRIMARY KEY(actor_id,request_id)
);
CREATE TABLE private.saker_federation_local_keys (
 actor_id uuid PRIMARY KEY REFERENCES private.saker_publication_actors(actor_id) ON DELETE CASCADE,
 key_id text NOT NULL UNIQUE CHECK(octet_length(key_id)BETWEEN 1 AND 2048),
 key_sha256 text NOT NULL CHECK(key_sha256 ~ '^[a-f0-9]{64}$'),
 public_key_pem text NOT NULL CHECK(octet_length(public_key_pem)BETWEEN 1 AND 1024),
 key_epoch bigint NOT NULL DEFAULT 1 CHECK(key_epoch>0),
 enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE private.saker_federation_peers (
 actor_uri text PRIMARY KEY CHECK(octet_length(actor_uri)BETWEEN 1 AND 2048),
 key_id text NOT NULL UNIQUE CHECK(octet_length(key_id)BETWEEN 1 AND 2048),
 key_sha256 text NOT NULL CHECK(key_sha256 ~ '^[a-f0-9]{64}$'),
 public_key_pem text NOT NULL CHECK(octet_length(public_key_pem)BETWEEN 1 AND 1024),
 key_epoch bigint NOT NULL DEFAULT 1 CHECK(key_epoch>0),
 enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE private.saker_federation_activities (
 actor_uri text NOT NULL,
 activity_id text NOT NULL,
 body_text text NOT NULL CHECK(octet_length(body_text)BETWEEN 1 AND 16384),
 body_sha256 text NOT NULL CHECK(body_sha256 ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_uri,activity_id),
 CHECK(encode(extensions.digest(convert_to(body_text,'UTF8'),'sha256'),'hex')=body_sha256)
);
CREATE TABLE private.saker_federation_relationships (
 local_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id) ON DELETE CASCADE,
 follow_id text NOT NULL,
 original_follow jsonb NOT NULL,
 state text NOT NULL CHECK(state IN('pending','accepted','rejected','revoked')),
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 PRIMARY KEY(local_actor,follow_id)
);
CREATE TABLE private.saker_federation_receipts (
 local_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id) ON DELETE CASCADE,
 actor_uri text NOT NULL,
 activity_id text NOT NULL,
 outcome jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(local_actor,actor_uri,activity_id),
 FOREIGN KEY(actor_uri,activity_id)REFERENCES private.saker_federation_activities(actor_uri,activity_id)
);
CREATE TABLE private.saker_federation_nonces (
 actor_uri text NOT NULL,
 key_id text NOT NULL,
 key_epoch bigint NOT NULL CHECK(key_epoch>0),
 signed_created bigint NOT NULL,
 signed_expires bigint NOT NULL CHECK(signed_expires>signed_created AND signed_expires-signed_created<=300),
 nonce text NOT NULL CHECK(nonce ~ '^[A-Za-z0-9_-]{16,128}$'),
 local_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id) ON DELETE CASCADE,
 activity_id text NOT NULL,
 body_sha256 text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(actor_uri,key_id,key_epoch,nonce),
 FOREIGN KEY(actor_uri,activity_id)REFERENCES private.saker_federation_activities(actor_uri,activity_id)
);
CREATE TABLE private.saker_federation_outbox (
 local_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id) ON DELETE CASCADE,
 actor_uri text NOT NULL,
 activity_id text NOT NULL,
 recipient_actor text NOT NULL,
 body_text text NOT NULL CHECK(octet_length(body_text)BETWEEN 1 AND 16384),
 body_sha256 text NOT NULL,
 policy_epoch bigint NOT NULL,
 consent_epoch bigint NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(local_actor,activity_id,recipient_actor),
 FOREIGN KEY(actor_uri,activity_id)REFERENCES private.saker_federation_activities(actor_uri,activity_id),
 CHECK(encode(extensions.digest(convert_to(body_text,'UTF8'),'sha256'),'hex')=body_sha256)
);
CREATE INDEX saker_federation_receipts_created ON private.saker_federation_receipts(created_at);
CREATE INDEX saker_federation_nonces_created ON private.saker_federation_nonces(created_at);
CREATE INDEX saker_federation_outbox_created ON private.saker_federation_outbox(created_at);
DO $$DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['settings','consent','consent_operations','local_keys','peers','activities','relationships','receipts','nonces','outbox']LOOP
  EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY','saker_federation_'||t);
  EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor','saker_federation_'||t);
 END LOOP;
END $$;
COMMENT ON TABLE private.saker_federation_nonces IS 'Finite local budget, not TTL cleanup: retain actor/key/nonce identity; fresh retry nonces stop at 65536 per admitted actor, except one effective Undo per existing live relationship. Repair/retention operations require a separately reviewed contract; activity and recipient tombstones must remain.';
COMMENT ON TABLE private.saker_federation_settings IS 'SQL custody only; disabled by default. instance_id must be copied from the attested canonical package identity, never generated here. This bounded candidate admits only disposable loopback canonical origins. Epoch increments on each policy change are an operator obligation until an admin control plane exists.';
COMMENT ON TABLE private.saker_federation_peers IS 'SQL custody only. Independently admitted actor/key binding; canonical Ed25519 SPKI PEM and SHA256 of SPKI DER. Key rotation/revocation increments key_epoch. Never official result issuer authority.';
COMMENT ON TABLE private.saker_federation_outbox IS 'Immutable reviewed relationship bytes, not a dispatch grant. A future worker must atomically recheck policy, consent, peer epoch, blocks and relationship before transmission; this migration provides no worker/lease/permit.';
COMMENT ON TABLE private.saker_federation_activities IS 'Only strict relationship activities. No private fitness/profile lookup. Retain digest tombstones for activity-ID equivocation; no automatic TTL deletion.';

CREATE FUNCTION private.saker_federation_executor()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 IF current_setting('role',true)IS DISTINCT FROM 'saker_federation_executor' THEN RAISE EXCEPTION 'Federation executor required' USING ERRCODE='42501';END IF;
END $$;
CREATE FUNCTION private.saker_federation_authorize(p_owner uuid,p_session uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE actor uuid;BEGIN
 PERFORM private.saker_federation_executor();
 PERFORM 1 FROM auth.users WHERE id=p_owner AND NOT is_anonymous AND deleted_at IS NULL AND(banned_until IS NULL OR banned_until<=now())FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Federation account unavailable' USING ERRCODE='42501';END IF;
 PERFORM 1 FROM auth.sessions WHERE id=p_session AND user_id=p_owner AND(not_after IS NULL OR not_after>now())FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Federation session unavailable' USING ERRCODE='42501';END IF;
 SELECT actor_id INTO actor FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Chosen actor unavailable' USING ERRCODE='P0002';END IF;
 RETURN actor;
END $$;
CREATE FUNCTION private.saker_federation_uri(p_uri text)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT p_uri IS NOT NULL AND octet_length(p_uri)BETWEEN 1 AND 2048 AND
 p_uri ~ '^(https://[a-z0-9][a-z0-9.-]*[a-z0-9](:[1-9][0-9]{0,4})?|http://127[.]0[.]0[.]1:5[7-9][0-9]{3})/[A-Za-z0-9_~./-]+$'
 AND p_uri !~ '/[.][.]?(/|$)' AND p_uri !~ '//$';
$$;
CREATE FUNCTION private.saker_federation_envelope(p_value jsonb)
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 IF jsonb_typeof(p_value)IS DISTINCT FROM 'object' OR NOT p_value?&ARRAY['@context','id','type','actor','object','to']OR
 p_value-ARRAY['@context','id','type','actor','object','to']<>'{}'::jsonb OR
 p_value->>'@context' IS DISTINCT FROM 'https://www.w3.org/ns/activitystreams' OR jsonb_typeof(p_value->'@context')IS DISTINCT FROM 'string' OR
 jsonb_typeof(p_value->'id')IS DISTINCT FROM 'string' OR NOT private.saker_federation_uri(p_value->>'id')OR
 jsonb_typeof(p_value->'actor')IS DISTINCT FROM 'string' OR NOT private.saker_federation_uri(p_value->>'actor')OR
 substring(p_value->>'id' FROM '^(https?://[^/]+)')IS DISTINCT FROM substring(p_value->>'actor' FROM '^(https?://[^/]+)')OR
 p_value->>'id'=p_value->>'actor' OR jsonb_typeof(p_value->'to')IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid federation activity' USING ERRCODE='22023';END IF;
 IF jsonb_array_length(p_value->'to')<>1 OR jsonb_typeof(p_value#>'{to,0}')IS DISTINCT FROM 'string' OR NOT private.saker_federation_uri(p_value#>>'{to,0}')THEN RAISE EXCEPTION 'Invalid federation recipient' USING ERRCODE='22023';END IF;
END $$;
CREATE FUNCTION private.saker_federation_validate(p_body text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE j jsonb;f jsonb;original json;BEGIN
 IF p_body IS NULL OR octet_length(p_body)NOT BETWEEN 1 AND 16384 THEN RAISE EXCEPTION 'Invalid federation activity' USING ERRCODE='22023';END IF;
 original:=p_body::json;
 IF NOT private.saker_publication_unique_json(original)THEN RAISE EXCEPTION 'Duplicate federation fields' USING ERRCODE='22023';END IF;
 j:=original::jsonb;PERFORM private.saker_federation_envelope(j);
 IF j->>'type'='Follow' THEN f:=j;
 ELSIF j->>'type' IN('Accept','Reject','Undo')THEN f:=j->'object';PERFORM private.saker_federation_envelope(f);
 ELSE RAISE EXCEPTION 'Unsupported federation activity' USING ERRCODE='22023';END IF;
 IF f->>'type'IS DISTINCT FROM 'Follow' OR jsonb_typeof(f->'object')IS DISTINCT FROM 'string' OR NOT private.saker_federation_uri(f->>'object')OR
 f->>'actor'=f->>'object' OR f->>'id'=f->>'object' OR f#>>'{to,0}'IS DISTINCT FROM f->>'object' THEN RAISE EXCEPTION 'Invalid original Follow' USING ERRCODE='22023';END IF;
 IF j->>'type'<>'Follow' THEN
  IF j->>'id'IN(f->>'id',f->>'actor',f->>'object')OR
   j->>'actor'IS DISTINCT FROM(CASE WHEN j->>'type'='Undo' THEN f->>'actor' ELSE f->>'object' END)OR
   j#>>'{to,0}'IS DISTINCT FROM(CASE WHEN j->>'type'='Undo' THEN f->>'object' ELSE f->>'actor' END)THEN RAISE EXCEPTION 'Invalid Follow authority' USING ERRCODE='22023';END IF;
 END IF;
 RETURN j;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Invalid federation activity' USING ERRCODE='22023';
END $$;
CREATE FUNCTION private.saker_federation_policy(p_actor uuid,p_withdrawal boolean DEFAULT false)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE s private.saker_federation_settings;c private.saker_federation_consent;a private.saker_publication_actors;BEGIN
 SELECT * INTO s FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 SELECT * INTO a FROM private.saker_publication_actors WHERE actor_id=p_actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Actor unavailable' USING ERRCODE='P0002';END IF;
 -- Remote activity cannot target a deleted, banned or anonymous local account.
 PERFORM 1 FROM auth.users WHERE id=a.owner_id AND NOT is_anonymous AND deleted_at IS NULL AND(banned_until IS NULL OR banned_until<=now())FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Actor unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO c FROM private.saker_federation_consent WHERE actor_id=p_actor FOR SHARE;
 IF s.canonical_origin IS NULL OR s.instance_id IS NULL OR c.actor_id IS NULL THEN RAISE EXCEPTION 'Federation unavailable' USING ERRCODE='42501';END IF;
 IF NOT p_withdrawal THEN
  IF NOT s.enabled OR NOT c.enabled OR NOT a.federation_enabled THEN RAISE EXCEPTION 'Federation disabled' USING ERRCODE='42501';END IF;
  PERFORM 1 FROM private.saker_actor_card_heads h JOIN private.saker_actor_card_operations o ON(o.owner_id=h.owner_id AND o.operation_id=h.operation_id)
   WHERE h.owner_id=a.owner_id AND h.state='published' AND h.revision=c.card_revision AND o.state='published' AND o.revision=h.revision FOR SHARE OF h,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Actor consent stale' USING ERRCODE='42501';END IF;
 END IF;
 RETURN s.canonical_origin||'/federation/actors/'||p_actor::text;
END $$;
CREATE FUNCTION public.saker_federation_consent_current(p_owner uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE actor uuid;s private.saker_federation_settings;c private.saker_federation_consent;BEGIN
 SELECT * INTO s FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 actor:=private.saker_federation_authorize(p_owner,p_session);
 SELECT * INTO c FROM private.saker_federation_consent WHERE actor_id=actor;
 RETURN jsonb_build_object('federation_version',1,'actor_id',actor,'actor_uri',s.canonical_origin||'/federation/actors/'||actor::text,'enabled',COALESCE(c.enabled,false),'card_revision',c.card_revision,'consent_epoch',COALESCE(c.epoch,0));
END $$;
CREATE FUNCTION public.saker_federation_consent(p_owner uuid,p_session uuid,p_request uuid,p_expected_epoch bigint,p_enabled boolean,p_card_revision integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE actor uuid;s private.saker_federation_settings;c private.saker_federation_consent;op private.saker_federation_consent_operations;ack jsonb;BEGIN
 SELECT * INTO s FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 actor:=private.saker_federation_authorize(p_owner,p_session);
 IF p_request IS NULL OR p_request::text!~'^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' OR p_expected_epoch IS NULL OR p_expected_epoch<0 OR p_enabled IS NULL OR p_card_revision IS NULL OR p_card_revision<1 THEN RAISE EXCEPTION 'Invalid consent' USING ERRCODE='22023';END IF;
 SELECT * INTO op FROM private.saker_federation_consent_operations WHERE actor_id=actor AND request_id=p_request;
 IF FOUND THEN
  IF op.expected_epoch IS DISTINCT FROM p_expected_epoch OR op.enabled IS DISTINCT FROM p_enabled OR op.card_revision IS DISTINCT FROM p_card_revision THEN RAISE EXCEPTION 'Consent request conflict' USING ERRCODE='23505';END IF;
  RETURN op.outcome;
 END IF;
 SELECT * INTO c FROM private.saker_federation_consent WHERE actor_id=actor;
 IF COALESCE(c.epoch,0)<>p_expected_epoch THEN RAISE EXCEPTION 'Consent epoch conflict' USING ERRCODE='23505';END IF;
 IF(SELECT count(*)FROM private.saker_federation_consent_operations WHERE actor_id=actor)>=4096 AND NOT(NOT p_enabled AND COALESCE(c.enabled,false))THEN RAISE EXCEPTION 'Consent quota exceeded' USING ERRCODE='54000';END IF;
 IF p_enabled THEN
  IF NOT s.enabled OR s.canonical_origin IS NULL OR s.instance_id IS NULL THEN RAISE EXCEPTION 'Federation disabled' USING ERRCODE='42501';END IF;
  PERFORM 1 FROM private.saker_actor_card_heads h JOIN private.saker_actor_card_operations o ON(o.owner_id=h.owner_id AND o.operation_id=h.operation_id)
   WHERE h.owner_id=p_owner AND h.state='published' AND h.revision=p_card_revision AND o.state='published' AND o.revision=h.revision FOR SHARE OF h,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Chosen card revision unavailable' USING ERRCODE='42501';END IF;
 END IF;
 INSERT INTO private.saker_federation_consent(actor_id,enabled,card_revision)VALUES(actor,p_enabled,p_card_revision)
 ON CONFLICT(actor_id)DO UPDATE SET enabled=excluded.enabled,card_revision=excluded.card_revision,epoch=private.saker_federation_consent.epoch+1 RETURNING * INTO c;
 UPDATE private.saker_publication_actors SET federation_enabled=p_enabled WHERE actor_id=actor;
 ack:=jsonb_build_object('federation_version',1,'request_id',p_request,'actor_id',actor,'actor_uri',s.canonical_origin||'/federation/actors/'||actor::text,'enabled',c.enabled,'card_revision',c.card_revision,'consent_epoch',c.epoch);
 INSERT INTO private.saker_federation_consent_operations(actor_id,request_id,expected_epoch,enabled,card_revision,outcome)VALUES(actor,p_request,p_expected_epoch,p_enabled,p_card_revision,ack);
 RETURN ack;
END $$;
CREATE FUNCTION public.saker_federation_discovery(p_actor uuid DEFAULT NULL,p_handle text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE actor uuid;uri text;s private.saker_federation_settings;k private.saker_federation_local_keys;review text;avatar jsonb;BEGIN
 PERFORM private.saker_federation_executor();
 IF(p_actor IS NULL)=(p_handle IS NULL)OR(p_handle IS NOT NULL AND p_handle!~'^[a-z0-9][a-z0-9_]{1,29}$')THEN RAISE EXCEPTION 'Invalid discovery target' USING ERRCODE='22023';END IF;
 SELECT * INTO s FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 IF NOT s.enabled OR s.canonical_origin IS NULL OR s.instance_id IS NULL THEN RETURN NULL;END IF;
 SELECT a.actor_id INTO actor FROM private.saker_publication_actors a JOIN private.saker_actor_card_heads h USING(owner_id) JOIN private.saker_actor_card_operations o ON(o.owner_id=h.owner_id AND o.operation_id=h.operation_id)
 WHERE h.state='published' AND o.state='published' AND o.revision=h.revision AND((p_actor IS NOT NULL AND a.actor_id=p_actor)OR(p_handle IS NOT NULL AND o.review_json::jsonb->>'handle'=p_handle));
 IF NOT FOUND THEN RETURN NULL;END IF;
 BEGIN uri:=private.saker_federation_policy(actor,false);EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE 'P0002' THEN RETURN NULL;END;
 SELECT * INTO k FROM private.saker_federation_local_keys WHERE actor_id=actor AND enabled FOR SHARE;
 IF NOT FOUND THEN RETURN NULL;END IF;
 SELECT o.review_json INTO review FROM private.saker_publication_actors a JOIN private.saker_actor_card_heads h USING(owner_id) JOIN private.saker_actor_card_operations o ON(o.owner_id=h.owner_id AND o.operation_id=h.operation_id)WHERE a.actor_id=actor;
 SELECT jsonb_build_object('revision',h.revision,'asset_id',m.asset_id,'sha256',m.sha256)INTO avatar FROM private.saker_publication_actors a JOIN private.saker_actor_card_heads h USING(owner_id) JOIN private.saker_actor_card_assets m ON(m.owner_id=h.owner_id AND m.operation_id=h.operation_id)WHERE a.actor_id=actor AND m.image_bytes IS NOT NULL AND review::jsonb->'avatar'<>'null'::jsonb;
 IF review::jsonb->'avatar'<>'null'::jsonb AND avatar IS NULL THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('published_avatar',avatar,'federation_version',1,'actor_id',actor,'actor_uri',uri,'instance_id',s.instance_id,'canonical_origin',s.canonical_origin,'review_json',review,'key_id',k.key_id,'key_sha256',k.key_sha256,'public_key_pem',k.public_key_pem,'key_epoch',k.key_epoch);
END $$;
CREATE FUNCTION private.saker_federation_apply(p_actor uuid,p_verified_actor text,p_body text,p_outbound boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE j jsonb;f jsonb;local_uri text;remote_uri text;hash text;prior private.saker_federation_activities;r private.saker_federation_relationships;ack jsonb;effect text:='none';next_state text;next_revision bigint;
BEGIN
 j:=private.saker_federation_validate(p_body);f:=CASE WHEN j->>'type'='Follow' THEN j ELSE j->'object' END;
 local_uri:=private.saker_federation_policy(p_actor,j->>'type'='Undo');
 IF(p_outbound AND j->>'actor'IS DISTINCT FROM local_uri)OR(NOT p_outbound AND j#>>'{to,0}'IS DISTINCT FROM local_uri)OR j->>'actor'IS DISTINCT FROM p_verified_actor THEN RAISE EXCEPTION 'Federation actor mismatch' USING ERRCODE='42501';END IF;
 remote_uri:=CASE WHEN p_outbound THEN j#>>'{to,0}' ELSE j->>'actor' END;
 IF remote_uri=local_uri THEN RAISE EXCEPTION 'Remote actor required' USING ERRCODE='22023';END IF;
 PERFORM 1 FROM private.saker_federation_peers WHERE actor_uri=remote_uri AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Peer unavailable' USING ERRCODE='42501';END IF;
 hash:=encode(extensions.digest(convert_to(p_body,'UTF8'),'sha256'),'hex');
 INSERT INTO private.saker_federation_activities(actor_uri,activity_id,body_text,body_sha256)VALUES(j->>'actor',j->>'id',p_body,hash)ON CONFLICT DO NOTHING;
 SELECT * INTO prior FROM private.saker_federation_activities WHERE actor_uri=j->>'actor' AND activity_id=j->>'id' FOR UPDATE;
 IF prior.body_sha256 IS DISTINCT FROM hash OR prior.body_text IS DISTINCT FROM p_body THEN RAISE EXCEPTION 'Federation identity equivocation' USING ERRCODE='23505';END IF;
 SELECT outcome INTO ack FROM private.saker_federation_receipts WHERE local_actor=p_actor AND actor_uri=j->>'actor' AND activity_id=j->>'id';
 IF FOUND THEN RETURN ack;END IF;
 SELECT * INTO r FROM private.saker_federation_relationships WHERE local_actor=p_actor AND follow_id=f->>'id' FOR UPDATE;
 IF FOUND AND r.original_follow IS DISTINCT FROM f THEN RAISE EXCEPTION 'Original Follow conflict' USING ERRCODE='23505';END IF;
 -- Intake exhaustion must not block an effective revocation of existing authority.
 IF(SELECT count(*)FROM private.saker_federation_receipts WHERE local_actor=p_actor)>=8192 AND NOT(j->>'type'='Undo' AND r.local_actor IS NOT NULL AND r.state IN('pending','accepted'))THEN RAISE EXCEPTION 'Federation quota exceeded' USING ERRCODE='54000';END IF;
 IF j->>'type'IN('Accept','Reject')AND r.local_actor IS NULL THEN RAISE EXCEPTION 'Unsolicited Follow decision' USING ERRCODE='23505';END IF;
 -- An Undo may precede its Follow, but may only create an inbound tombstone.
 IF p_outbound AND j->>'type'='Undo' AND r.local_actor IS NULL THEN RAISE EXCEPTION 'Unknown original Follow' USING ERRCODE='23505';END IF;
 next_state:=r.state;next_revision:=COALESCE(r.revision,0);
 IF j->>'type'='Follow' AND r.local_actor IS NULL THEN next_state:='pending';effect:='request';
 ELSIF j->>'type'='Undo' AND r.state IS DISTINCT FROM 'revoked' THEN next_state:='revoked';effect:='revoke';
 ELSIF j->>'type'IN('Accept','Reject')AND r.state='pending' THEN next_state:=CASE WHEN j->>'type'='Accept' THEN 'accepted' ELSE 'rejected' END;effect:=CASE WHEN j->>'type'='Accept' THEN 'accept' ELSE 'reject' END;
 END IF;
 IF effect<>'none' THEN
  next_revision:=next_revision+1;
  INSERT INTO private.saker_federation_relationships(local_actor,follow_id,original_follow,state,revision)VALUES(p_actor,f->>'id',f,next_state,next_revision)
  ON CONFLICT(local_actor,follow_id)DO UPDATE SET state=excluded.state,revision=excluded.revision;
 END IF;
 ack:=jsonb_build_object('federation_version',1,'actor_id',p_actor,'activity_id',j->>'id','body_sha256',hash,'follow_id',f->>'id','state',next_state,'revision',next_revision,'effect',effect);
 INSERT INTO private.saker_federation_receipts(local_actor,actor_uri,activity_id,outcome)VALUES(p_actor,j->>'actor',j->>'id',ack);
 IF p_outbound AND effect<>'none' THEN
  INSERT INTO private.saker_federation_outbox(local_actor,actor_uri,activity_id,recipient_actor,body_text,body_sha256,policy_epoch,consent_epoch)
   SELECT p_actor,j->>'actor',j->>'id',remote_uri,p_body,hash,s.epoch,c.epoch FROM private.saker_federation_settings s JOIN private.saker_federation_consent c ON c.actor_id=p_actor WHERE s.singleton;
 END IF;
 RETURN ack;
END $$;
CREATE FUNCTION public.saker_federation_send(p_owner uuid,p_session uuid,p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE actor uuid;origin text;BEGIN
 -- Consistent policy->actor lock order with consent and inbound admission.
 SELECT canonical_origin INTO origin FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 actor:=private.saker_federation_authorize(p_owner,p_session);
 RETURN private.saker_federation_apply(actor,origin||'/federation/actors/'||actor::text,p_body,true);
END $$;
CREATE FUNCTION public.saker_federation_peer(p_actor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE p private.saker_federation_peers;BEGIN
 PERFORM private.saker_federation_executor();
 SELECT * INTO p FROM private.saker_federation_peers WHERE actor_uri=p_actor AND enabled;
 IF NOT FOUND THEN RAISE EXCEPTION 'Peer unavailable' USING ERRCODE='P0002';END IF;
 RETURN jsonb_build_object('federation_version',1,'actor_uri',p.actor_uri,'key_id',p.key_id,'key_sha256',p.key_sha256,'public_key_pem',p.public_key_pem,'key_epoch',p.key_epoch);
END $$;
CREATE FUNCTION public.saker_federation_receive(p_recipient uuid,p_verified_actor text,p_key_id text,p_key_sha256 text,p_key_epoch bigint,p_nonce text,p_created bigint,p_expires bigint,p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p private.saker_federation_peers;n private.saker_federation_nonces;j jsonb;hash text;ack jsonb;BEGIN
 PERFORM private.saker_federation_executor();
 -- Serialize nonce budgets across recipients without sharing state with user commands.
 PERFORM pg_advisory_xact_lock(hashtextextended('saker_federation_nonce|'||COALESCE(p_verified_actor,''),0));
 -- Live peer/key epoch check precedes even a previously successful retry.
 SELECT * INTO p FROM private.saker_federation_peers WHERE actor_uri=p_verified_actor AND enabled FOR SHARE;
 IF NOT FOUND OR p.key_id IS DISTINCT FROM p_key_id OR p.key_sha256 IS DISTINCT FROM p_key_sha256 OR p.key_epoch IS DISTINCT FROM p_key_epoch THEN RAISE EXCEPTION 'Peer key unavailable' USING ERRCODE='42501';END IF;
 IF p_created IS NULL OR p_expires IS NULL OR p_created<0 OR p_expires<=p_created OR p_expires::numeric-p_created::numeric>300 OR extract(epoch FROM clock_timestamp())<p_created-60 OR extract(epoch FROM clock_timestamp())>p_expires+60 THEN RAISE EXCEPTION 'Invalid signature time' USING ERRCODE='42501';END IF;
 IF p_nonce IS NULL OR p_nonce!~'^[A-Za-z0-9_-]{16,128}$' THEN RAISE EXCEPTION 'Invalid transport nonce' USING ERRCODE='22023';END IF;
 j:=private.saker_federation_validate(p_body);
 IF j->>'actor'IS DISTINCT FROM p_verified_actor THEN RAISE EXCEPTION 'Signer mismatch' USING ERRCODE='42501';END IF;
 -- At the nonce budget, only one effective Undo per existing live relationship
 -- can add a receipt. Unknown/no-op Undo and fresh retries cannot grow it.
 IF NOT EXISTS(SELECT 1 FROM private.saker_federation_nonces WHERE actor_uri=p_verified_actor AND key_id=p_key_id AND key_epoch=p_key_epoch AND nonce=p_nonce)AND(SELECT count(*)FROM private.saker_federation_nonces WHERE actor_uri=p_verified_actor)>=65536 THEN
  PERFORM private.saker_federation_policy(p_recipient,j->>'type'='Undo');
  IF j->>'type'<>'Undo' OR NOT EXISTS(SELECT 1 FROM private.saker_federation_relationships WHERE local_actor=p_recipient AND follow_id=j#>>'{object,id}' AND original_follow=j->'object' AND state IN('pending','accepted'))THEN RAISE EXCEPTION 'Transport nonce quota exceeded' USING ERRCODE='54000';END IF;
 END IF;
 hash:=encode(extensions.digest(convert_to(p_body,'UTF8'),'sha256'),'hex');
 -- Apply and nonce insert are one transaction; a nonce collision rolls back all
 -- effects. Fresh nonce retry still reuses the original recipient outcome.
 ack:=private.saker_federation_apply(p_recipient,p_verified_actor,p_body,false);
 INSERT INTO private.saker_federation_nonces(actor_uri,key_id,key_epoch,nonce,signed_created,signed_expires,local_actor,activity_id,body_sha256)VALUES(p_verified_actor,p_key_id,p_key_epoch,p_nonce,p_created,p_expires,p_recipient,j->>'id',hash)ON CONFLICT DO NOTHING;
 SELECT * INTO n FROM private.saker_federation_nonces WHERE actor_uri=p_verified_actor AND key_id=p_key_id AND key_epoch=p_key_epoch AND nonce=p_nonce FOR UPDATE;
 IF n.signed_created IS DISTINCT FROM p_created OR n.signed_expires IS DISTINCT FROM p_expires OR n.local_actor IS DISTINCT FROM p_recipient OR n.activity_id IS DISTINCT FROM j->>'id' OR n.body_sha256 IS DISTINCT FROM hash THEN RAISE EXCEPTION 'Transport nonce conflict' USING ERRCODE='23505';END IF;
 RETURN ack;
END $$;
DO $$DECLARE f record;BEGIN
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE(n.nspname='private'AND p.proname LIKE 'saker_federation_%')OR(n.nspname='public'AND p.proname IN('saker_federation_consent','saker_federation_consent_current','saker_federation_discovery','saker_federation_send','saker_federation_peer','saker_federation_receive'))LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor',f.signature);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.saker_federation_consent(uuid,uuid,uuid,bigint,boolean,integer),public.saker_federation_consent_current(uuid,uuid),public.saker_federation_discovery(uuid,text),public.saker_federation_send(uuid,uuid,text),public.saker_federation_peer(text),public.saker_federation_receive(uuid,text,text,text,bigint,text,bigint,bigint,text)TO saker_federation_executor;
NOTIFY pgrst,'reload schema';
COMMIT;
