-- Disposable-local dispatch candidate. No network or process supervision in SQL.
-- One host supervisor must cancel/join the previous worker before replacement.
-- Lease expiry never grants takeover or proves that an earlier body was not sent.
BEGIN;
CREATE ROLE saker_federation_dispatch NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT saker_federation_dispatch TO authenticator;
GRANT USAGE ON SCHEMA public TO saker_federation_dispatch;
ALTER TABLE private.saker_federation_peers ADD COLUMN inbox_uri text;
COMMENT ON COLUMN private.saker_federation_peers.inbox_uri IS 'Custody-admitted exact actor-document inbox. NULL blocks dispatch; never inferred from arbitrary user input.';
CREATE TABLE private.saker_federation_jobs (
 job_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 local_actor uuid NOT NULL,
 actor_uri text NOT NULL,
 activity_id text NOT NULL,
 recipient_actor text NOT NULL,
 inbox_uri text,
 local_key_id text,
 local_key_epoch bigint,
 local_key_sha256 text,
 peer_key_epoch bigint,
 peer_key_sha256 text,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN('queued','leased','delivered','cancelled_before_send','failed_before_send','uncertain_prior_delivery')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 8),
 current_lease uuid,
 cancel_requested boolean NOT NULL DEFAULT false,
 cancel_event uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(local_actor,activity_id,recipient_actor),
 FOREIGN KEY(local_actor,activity_id,recipient_actor)REFERENCES private.saker_federation_outbox(local_actor,activity_id,recipient_actor)ON DELETE CASCADE
);
CREATE INDEX saker_federation_jobs_queue ON private.saker_federation_jobs(state,created_at,job_id);
CREATE TABLE private.saker_federation_leases (
 lease_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 job_id uuid NOT NULL REFERENCES private.saker_federation_jobs(job_id)ON DELETE CASCADE,
 worker_id uuid NOT NULL,
 attempt integer NOT NULL CHECK(attempt BETWEEN 1 AND 8),
 expires_at timestamptz NOT NULL,
 cancel_requested boolean NOT NULL DEFAULT false,
 cancel_event uuid,
 terminal_outcome text CHECK(terminal_outcome IN('delivered','cancelled_before_send','failed_before_send','uncertain_prior_delivery')),
 peer_receipt jsonb,
 finished_at timestamptz,
 UNIQUE(job_id,attempt),UNIQUE(job_id,lease_id,worker_id),
 CHECK((terminal_outcome IS NULL)=(finished_at IS NULL))
);
CREATE TABLE private.saker_federation_permits (
 permit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 job_id uuid NOT NULL,
 lease_id uuid NOT NULL UNIQUE,
 worker_id uuid NOT NULL,
 body_sha256 text NOT NULL,
 policy_epoch bigint NOT NULL,
 consent_epoch bigint NOT NULL,
 relationship_revision bigint NOT NULL,
 key_epoch bigint NOT NULL,
 peer_key_epoch bigint NOT NULL,
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 seconds',
 cancel_requested boolean NOT NULL DEFAULT false,
 terminal_outcome text CHECK(terminal_outcome IN('delivered','cancelled_before_send','failed_before_send','uncertain_prior_delivery')),
 FOREIGN KEY(job_id,lease_id,worker_id)REFERENCES private.saker_federation_leases(job_id,lease_id,worker_id)ON DELETE CASCADE
);
CREATE TABLE private.saker_federation_revocations (
 revocation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 local_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 request_id uuid NOT NULL,
 consent_epoch bigint NOT NULL,
 deadline timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 seconds',
 UNIQUE(local_actor,request_id)
);
CREATE TABLE private.saker_federation_revocation_leases (
 revocation_id uuid NOT NULL REFERENCES private.saker_federation_revocations(revocation_id)ON DELETE CASCADE,
 lease_id uuid NOT NULL REFERENCES private.saker_federation_leases(lease_id)ON DELETE CASCADE,
 permit_id uuid REFERENCES private.saker_federation_permits(permit_id)ON DELETE CASCADE,
 uncertain_at timestamptz,
 PRIMARY KEY(revocation_id,lease_id)
);
DO $$DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['jobs','leases','permits','revocations','revocation_leases']LOOP
  EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY','saker_federation_'||t);
  EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch','saker_federation_'||t);
 END LOOP;
END $$;
CREATE FUNCTION private.saker_federation_dispatch_authorize()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 IF current_setting('role',true)IS DISTINCT FROM 'saker_federation_dispatch' THEN RAISE EXCEPTION 'Dispatch executor required' USING ERRCODE='42501';END IF;
END $$;
CREATE FUNCTION private.saker_federation_queue_job()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 INSERT INTO private.saker_federation_jobs(local_actor,actor_uri,activity_id,recipient_actor,inbox_uri,local_key_id,local_key_epoch,local_key_sha256,peer_key_epoch,peer_key_sha256)
 SELECT NEW.local_actor,NEW.actor_uri,NEW.activity_id,NEW.recipient_actor,p.inbox_uri,k.key_id,k.key_epoch,k.key_sha256,p.key_epoch,p.key_sha256
 FROM private.saker_federation_peers p LEFT JOIN private.saker_federation_local_keys k ON k.actor_id=NEW.local_actor WHERE p.actor_uri=NEW.recipient_actor;
 IF NOT FOUND THEN RAISE EXCEPTION 'Admitted dispatch peer unavailable' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER saker_federation_queue_job AFTER INSERT ON private.saker_federation_outbox FOR EACH ROW EXECUTE FUNCTION private.saker_federation_queue_job();
INSERT INTO private.saker_federation_jobs(local_actor,actor_uri,activity_id,recipient_actor,inbox_uri,local_key_id,local_key_epoch,local_key_sha256,peer_key_epoch,peer_key_sha256)
 SELECT o.local_actor,o.actor_uri,o.activity_id,o.recipient_actor,p.inbox_uri,k.key_id,k.key_epoch,k.key_sha256,p.key_epoch,p.key_sha256 FROM private.saker_federation_outbox o JOIN private.saker_federation_peers p ON p.actor_uri=o.recipient_actor LEFT JOIN private.saker_federation_local_keys k ON k.actor_id=o.local_actor;

CREATE FUNCTION private.saker_federation_cancel_jobs(p_actor uuid DEFAULT NULL,p_follow text DEFAULT NULL,p_peer text DEFAULT NULL,p_event uuid DEFAULT gen_random_uuid(),p_all boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 -- Caller already holds the changed authority. Job-only mutations take no new
 -- authority locks, so claim (job-only) cannot invert the permit lock order.
 UPDATE private.saker_federation_jobs j SET cancel_requested=true,cancel_event=COALESCE(j.cancel_event,p_event),state=CASE WHEN j.state='queued' THEN 'cancelled_before_send' ELSE j.state END
 FROM private.saker_federation_outbox o WHERE(o.local_actor,o.activity_id,o.recipient_actor)=(j.local_actor,j.activity_id,j.recipient_actor)
 AND(p_actor IS NULL OR j.local_actor=p_actor)AND(p_peer IS NULL OR j.recipient_actor=p_peer)
 AND(p_follow IS NULL OR COALESCE(o.body_text::jsonb#>>'{object,id}',o.body_text::jsonb->>'id')=p_follow)
 AND(p_all OR o.body_text::jsonb->>'type'<>'Undo')AND j.state IN('queued','leased','uncertain_prior_delivery');
 UPDATE private.saker_federation_leases l SET cancel_requested=true,cancel_event=j.cancel_event FROM private.saker_federation_jobs j WHERE l.job_id=j.job_id AND j.cancel_requested AND l.terminal_outcome IS NULL;
 UPDATE private.saker_federation_permits p SET cancel_requested=true FROM private.saker_federation_leases l WHERE l.lease_id=p.lease_id AND l.cancel_requested AND p.terminal_outcome IS NULL;
END $$;
CREATE FUNCTION private.saker_federation_cancel_authority()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 IF TG_TABLE_NAME='saker_federation_settings' THEN
  IF TG_OP='DELETE' THEN PERFORM private.saker_federation_cancel_jobs(NULL,NULL,NULL,gen_random_uuid(),true);ELSE PERFORM private.saker_federation_cancel_jobs(NULL,NULL,NULL,gen_random_uuid(),OLD.instance_id IS DISTINCT FROM NEW.instance_id OR OLD.canonical_origin IS DISTINCT FROM NEW.canonical_origin);END IF;
 ELSIF TG_TABLE_NAME='saker_federation_peers' THEN
  IF TG_OP='DELETE' THEN PERFORM private.saker_federation_cancel_jobs(NULL,NULL,OLD.actor_uri,gen_random_uuid(),true);ELSE PERFORM private.saker_federation_cancel_jobs(NULL,NULL,OLD.actor_uri,gen_random_uuid(),OLD.key_id IS DISTINCT FROM NEW.key_id OR OLD.key_epoch IS DISTINCT FROM NEW.key_epoch OR OLD.key_sha256 IS DISTINCT FROM NEW.key_sha256 OR OLD.inbox_uri IS DISTINCT FROM NEW.inbox_uri);END IF;
 ELSIF TG_TABLE_NAME='saker_federation_relationships' THEN
  IF TG_OP='DELETE' THEN PERFORM private.saker_federation_cancel_jobs(OLD.local_actor,OLD.follow_id,NULL,gen_random_uuid(),true);ELSIF NEW.state IN('rejected','revoked')THEN PERFORM private.saker_federation_cancel_jobs(NEW.local_actor,NEW.follow_id);END IF;
 ELSIF TG_TABLE_NAME='saker_federation_consent' THEN
  IF TG_OP='DELETE' THEN PERFORM private.saker_federation_cancel_jobs(OLD.actor_id);ELSE PERFORM private.saker_federation_cancel_jobs(NEW.actor_id);END IF;
 ELSIF TG_TABLE_NAME='saker_actor_card_heads' THEN
  IF EXISTS(SELECT 1 FROM private.saker_publication_actors WHERE owner_id=OLD.owner_id)THEN PERFORM private.saker_federation_cancel_jobs((SELECT actor_id FROM private.saker_publication_actors WHERE owner_id=OLD.owner_id));END IF;
 ELSIF TG_TABLE_NAME='saker_publication_actors' THEN PERFORM private.saker_federation_cancel_jobs(NEW.actor_id); ELSIF TG_TABLE_NAME='saker_federation_local_keys' THEN
  -- Key rotation/revocation cancels withdrawal jobs as well: old signing
  -- authority must never remain usable merely because a body is an Undo.
  UPDATE private.saker_federation_jobs SET cancel_requested=true,cancel_event=COALESCE(cancel_event,gen_random_uuid()),state=CASE WHEN state='queued' THEN 'cancelled_before_send' ELSE state END WHERE local_actor=OLD.actor_id AND state IN('queued','leased','uncertain_prior_delivery');
  UPDATE private.saker_federation_leases l SET cancel_requested=true,cancel_event=j.cancel_event FROM private.saker_federation_jobs j WHERE l.job_id=j.job_id AND j.local_actor=OLD.actor_id AND l.terminal_outcome IS NULL;
  UPDATE private.saker_federation_permits p SET cancel_requested=true FROM private.saker_federation_leases l WHERE l.lease_id=p.lease_id AND l.cancel_requested AND p.terminal_outcome IS NULL;
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER saker_federation_dispatch_settings AFTER UPDATE ON private.saker_federation_settings FOR EACH ROW WHEN(OLD IS DISTINCT FROM NEW)EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TRIGGER saker_federation_dispatch_consent AFTER UPDATE ON private.saker_federation_consent FOR EACH ROW WHEN(OLD IS DISTINCT FROM NEW)EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TRIGGER saker_federation_dispatch_peer AFTER UPDATE ON private.saker_federation_peers FOR EACH ROW WHEN(OLD IS DISTINCT FROM NEW)EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TRIGGER saker_federation_dispatch_relationship AFTER UPDATE ON private.saker_federation_relationships FOR EACH ROW WHEN(OLD.state IS DISTINCT FROM NEW.state)EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TRIGGER saker_federation_dispatch_local_key AFTER UPDATE ON private.saker_federation_local_keys FOR EACH ROW WHEN(OLD IS DISTINCT FROM NEW)EXECUTE FUNCTION private.saker_federation_cancel_authority();

CREATE TRIGGER saker_federation_dispatch_settings_delete AFTER DELETE ON private.saker_federation_settings FOR EACH ROW EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TRIGGER saker_federation_dispatch_consent_delete AFTER DELETE ON private.saker_federation_consent FOR EACH ROW EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TRIGGER saker_federation_dispatch_peer_delete AFTER DELETE ON private.saker_federation_peers FOR EACH ROW EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TRIGGER saker_federation_dispatch_relationship_delete AFTER DELETE ON private.saker_federation_relationships FOR EACH ROW EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TRIGGER saker_federation_dispatch_local_key_delete AFTER DELETE ON private.saker_federation_local_keys FOR EACH ROW EXECUTE FUNCTION private.saker_federation_cancel_authority();
-- A pending/unknown delivery cannot disappear through account/outbox cascades.
-- Recoverable refusal preserves the exact joinable audit; a separately reviewed
-- custody repair is required for unresolved uncertainty before destructive erase.
CREATE FUNCTION private.saker_federation_dispatch_delete_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE blocked boolean;BEGIN
 IF TG_TABLE_NAME='saker_publication_actors' THEN
  SELECT EXISTS(SELECT 1 FROM private.saker_federation_jobs j JOIN private.saker_federation_leases l USING(job_id)WHERE j.local_actor=OLD.actor_id AND(l.terminal_outcome IS NULL OR l.terminal_outcome='uncertain_prior_delivery'))INTO blocked;
 ELSIF TG_TABLE_NAME='saker_federation_outbox' THEN
  SELECT EXISTS(SELECT 1 FROM private.saker_federation_jobs j JOIN private.saker_federation_leases l USING(job_id)WHERE(j.local_actor,j.activity_id,j.recipient_actor)=(OLD.local_actor,OLD.activity_id,OLD.recipient_actor)AND(l.terminal_outcome IS NULL OR l.terminal_outcome='uncertain_prior_delivery'))INTO blocked;
 ELSIF TG_TABLE_NAME='saker_federation_jobs' THEN
  SELECT EXISTS(SELECT 1 FROM private.saker_federation_leases WHERE job_id=OLD.job_id AND(terminal_outcome IS NULL OR terminal_outcome='uncertain_prior_delivery'))INTO blocked;
 ELSIF TG_TABLE_NAME='saker_federation_leases' OR TG_TABLE_NAME='saker_federation_permits' THEN blocked:=OLD.terminal_outcome IS NULL OR OLD.terminal_outcome='uncertain_prior_delivery';
 END IF;
 IF blocked THEN RAISE EXCEPTION 'Federation delivery join or uncertainty repair required before erasure' USING ERRCODE='55000';END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER saker_federation_actor_erasure_guard BEFORE DELETE ON private.saker_publication_actors FOR EACH ROW EXECUTE FUNCTION private.saker_federation_dispatch_delete_guard();
CREATE TRIGGER saker_federation_outbox_erasure_guard BEFORE DELETE ON private.saker_federation_outbox FOR EACH ROW EXECUTE FUNCTION private.saker_federation_dispatch_delete_guard();
CREATE TRIGGER saker_federation_job_erasure_guard BEFORE DELETE ON private.saker_federation_jobs FOR EACH ROW EXECUTE FUNCTION private.saker_federation_dispatch_delete_guard();
CREATE TRIGGER saker_federation_lease_erasure_guard BEFORE DELETE ON private.saker_federation_leases FOR EACH ROW EXECUTE FUNCTION private.saker_federation_dispatch_delete_guard();
CREATE TRIGGER saker_federation_permit_erasure_guard BEFORE DELETE ON private.saker_federation_permits FOR EACH ROW EXECUTE FUNCTION private.saker_federation_dispatch_delete_guard();
CREATE TRIGGER saker_federation_dispatch_card_head AFTER UPDATE ON private.saker_actor_card_heads FOR EACH ROW WHEN(OLD.state IS DISTINCT FROM NEW.state OR OLD.revision IS DISTINCT FROM NEW.revision OR OLD.operation_id IS DISTINCT FROM NEW.operation_id)EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TRIGGER saker_federation_dispatch_card_head_delete AFTER DELETE ON private.saker_actor_card_heads FOR EACH ROW EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TRIGGER saker_federation_dispatch_actor_flag AFTER UPDATE OF federation_enabled ON private.saker_publication_actors FOR EACH ROW WHEN(OLD.federation_enabled IS DISTINCT FROM NEW.federation_enabled)EXECUTE FUNCTION private.saker_federation_cancel_authority();
-- Auth's service writer does not have private publication table access. This
-- narrow trigger-only definer validates its attachment/operation and only
-- invalidates already-authorized jobs for the updated account; no caller input,
-- user_metadata authority, public EXECUTE grant or private data projection.
CREATE FUNCTION private.saker_federation_dispatch_user_policy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE actor uuid;BEGIN
 IF TG_RELID IS DISTINCT FROM 'auth.users'::regclass OR TG_OP IS DISTINCT FROM 'UPDATE' THEN RAISE EXCEPTION 'Invalid account policy trigger' USING ERRCODE='42501';END IF;
 SELECT actor_id INTO actor FROM private.saker_publication_actors WHERE owner_id=NEW.id;
 IF FOUND THEN PERFORM private.saker_federation_cancel_jobs(actor,NULL,NULL,gen_random_uuid(),true);END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER saker_federation_dispatch_user_policy AFTER UPDATE OF banned_until,deleted_at,is_anonymous ON auth.users FOR EACH ROW WHEN(OLD.banned_until IS DISTINCT FROM NEW.banned_until OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at OR OLD.is_anonymous IS DISTINCT FROM NEW.is_anonymous)EXECUTE FUNCTION private.saker_federation_dispatch_user_policy();
CREATE FUNCTION private.saker_federation_dispatch_job_lock(p_job uuid)
RETURNS private.saker_federation_jobs LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE j private.saker_federation_jobs;f jsonb;BEGIN
 SELECT * INTO j FROM private.saker_federation_jobs WHERE job_id=p_job;
 IF NOT FOUND THEN RAISE EXCEPTION 'Dispatch job unavailable' USING ERRCODE='P0002';END IF;
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 -- Match existing account/session authorization's owner-before-actor locks.
 PERFORM 1 FROM auth.users u JOIN private.saker_publication_actors a ON a.owner_id=u.id WHERE a.actor_id=j.local_actor FOR SHARE OF u;
 PERFORM 1 FROM private.saker_publication_actors WHERE actor_id=j.local_actor FOR UPDATE;
 PERFORM 1 FROM private.saker_federation_consent WHERE actor_id=j.local_actor FOR SHARE;
 PERFORM 1 FROM private.saker_federation_local_keys WHERE actor_id=j.local_actor FOR SHARE;
 PERFORM 1 FROM private.saker_federation_peers WHERE actor_uri=j.recipient_actor FOR SHARE;
 SELECT CASE WHEN body_text::jsonb->>'type'='Follow' THEN body_text::jsonb ELSE body_text::jsonb->'object' END INTO f FROM private.saker_federation_outbox WHERE(local_actor,activity_id,recipient_actor)=(j.local_actor,j.activity_id,j.recipient_actor);
 PERFORM 1 FROM private.saker_federation_relationships WHERE local_actor=j.local_actor AND follow_id=f->>'id' FOR SHARE;
 SELECT * INTO j FROM private.saker_federation_jobs WHERE job_id=p_job FOR UPDATE;
 RETURN j;
END $$;
CREATE FUNCTION private.saker_federation_permit_view(p private.saker_federation_permits)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$SELECT jsonb_build_object('worker_id',p.worker_id,'job_id',p.job_id,'lease_id',p.lease_id,'permit_id',p.permit_id,'body_sha256',p.body_sha256,'issued_at',floor(extract(epoch FROM p.issued_at))::bigint,'expires_at',floor(extract(epoch FROM p.expires_at))::bigint,'key_epoch',p.key_epoch,'peer_key_epoch',p.peer_key_epoch,'cancel_requested',p.cancel_requested,'terminal_outcome',p.terminal_outcome)$$;
CREATE FUNCTION public.saker_federation_dispatch_claim(p_worker uuid,p_limit integer DEFAULT 4)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE j private.saker_federation_jobs;l private.saker_federation_leases;o private.saker_federation_outbox;rows jsonb:='[]';BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 IF p_worker IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 4 THEN RAISE EXCEPTION 'Invalid claim' USING ERRCODE='22023';END IF;
 FOR j IN SELECT * FROM private.saker_federation_jobs WHERE state='queued' AND NOT cancel_requested AND attempts<8 ORDER BY created_at,job_id LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
  INSERT INTO private.saker_federation_leases(job_id,worker_id,attempt,expires_at)VALUES(j.job_id,p_worker,j.attempts+1,clock_timestamp()+interval '60 seconds')RETURNING * INTO l;
  UPDATE private.saker_federation_jobs SET state='leased',attempts=l.attempt,current_lease=l.lease_id WHERE job_id=j.job_id;
  SELECT * INTO o FROM private.saker_federation_outbox WHERE(local_actor,activity_id,recipient_actor)=(j.local_actor,j.activity_id,j.recipient_actor);
  rows:=rows||jsonb_build_array(jsonb_build_object('worker_id',p_worker,'job_id',j.job_id,'lease_id',l.lease_id,'lease_expires_at',floor(extract(epoch FROM l.expires_at))::bigint,'actor_id',j.local_actor,'actor_uri',j.actor_uri,'recipient_actor',j.recipient_actor,'inbox_uri',j.inbox_uri,'activity_id',j.activity_id,'body_sha256',o.body_sha256,'body_text',o.body_text,'key_id',j.local_key_id,'key_sha256',j.local_key_sha256,'key_epoch',j.local_key_epoch,'peer_key_epoch',j.peer_key_epoch,'attempt',l.attempt));
 END LOOP;RETURN rows;
END $$;
CREATE FUNCTION public.saker_federation_dispatch_permit(p_worker uuid,p_job uuid,p_lease uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE j private.saker_federation_jobs;l private.saker_federation_leases;p private.saker_federation_permits;o private.saker_federation_outbox;s private.saker_federation_settings;c private.saker_federation_consent;k private.saker_federation_local_keys;peer private.saker_federation_peers;r private.saker_federation_relationships;body jsonb;f jsonb;withdrawal boolean;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();j:=private.saker_federation_dispatch_job_lock(p_job);
 SELECT * INTO l FROM private.saker_federation_leases WHERE lease_id=p_lease AND job_id=p_job AND worker_id=p_worker FOR UPDATE;
 IF NOT FOUND OR j.current_lease IS DISTINCT FROM p_lease THEN RAISE EXCEPTION 'Lease identity mismatch' USING ERRCODE='42501';END IF;
 SELECT * INTO p FROM private.saker_federation_permits WHERE lease_id=p_lease;
 IF FOUND THEN RETURN private.saker_federation_permit_view(p);END IF;
 IF j.state<>'leased' OR j.cancel_requested OR l.cancel_requested OR l.terminal_outcome IS NOT NULL OR l.expires_at<=clock_timestamp()THEN RAISE EXCEPTION 'Lease unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO o FROM private.saker_federation_outbox WHERE(local_actor,activity_id,recipient_actor)=(j.local_actor,j.activity_id,j.recipient_actor);
 body:=private.saker_federation_validate(o.body_text);f:=CASE WHEN body->>'type'='Follow' THEN body ELSE body->'object' END;withdrawal:=body->>'type'='Undo';
 PERFORM private.saker_federation_policy(j.local_actor,withdrawal);
 SELECT * INTO s FROM private.saker_federation_settings WHERE singleton;
 SELECT * INTO c FROM private.saker_federation_consent WHERE actor_id=j.local_actor;
 SELECT * INTO k FROM private.saker_federation_local_keys WHERE actor_id=j.local_actor;
 SELECT * INTO peer FROM private.saker_federation_peers WHERE actor_uri=j.recipient_actor;
 SELECT * INTO r FROM private.saker_federation_relationships WHERE local_actor=j.local_actor AND follow_id=f->>'id';
 IF k.actor_id IS NULL OR peer.actor_uri IS NULL OR r.local_actor IS NULL OR NOT COALESCE(k.enabled,false)OR k.key_id IS DISTINCT FROM j.local_key_id OR k.key_epoch IS DISTINCT FROM j.local_key_epoch OR k.key_sha256 IS DISTINCT FROM j.local_key_sha256 OR peer.key_epoch IS DISTINCT FROM j.peer_key_epoch OR peer.key_sha256 IS DISTINCT FROM j.peer_key_sha256 OR peer.inbox_uri IS NULL OR peer.inbox_uri IS DISTINCT FROM j.inbox_uri OR NOT private.saker_federation_uri(peer.inbox_uri)OR substring(peer.inbox_uri FROM '^(https?://[^/]+)')IS DISTINCT FROM substring(peer.actor_uri FROM '^(https?://[^/]+)')OR r.original_follow IS DISTINCT FROM f OR o.body_sha256 IS DISTINCT FROM encode(extensions.digest(convert_to(o.body_text,'UTF8'),'sha256'),'hex')THEN RAISE EXCEPTION 'Dispatch authority changed' USING ERRCODE='42501';END IF;
 IF withdrawal THEN
  IF r.state<>'revoked' OR f->>'actor'IS DISTINCT FROM j.actor_uri OR f->>'object'IS DISTINCT FROM j.recipient_actor THEN RAISE EXCEPTION 'Withdrawal authority missing' USING ERRCODE='42501';END IF;
 ELSE
  IF NOT peer.enabled OR s.epoch IS DISTINCT FROM o.policy_epoch OR c.epoch IS DISTINCT FROM o.consent_epoch OR(body->>'type'='Follow'AND r.state NOT IN('pending','accepted'))OR(body->>'type'='Accept'AND r.state<>'accepted')OR(body->>'type'='Reject'AND r.state<>'rejected')THEN RAISE EXCEPTION 'Disclosure authority revoked' USING ERRCODE='42501';END IF;
 END IF;
 INSERT INTO private.saker_federation_permits(job_id,lease_id,worker_id,body_sha256,policy_epoch,consent_epoch,relationship_revision,key_epoch,peer_key_epoch,issued_at,expires_at)VALUES(p_job,p_lease,p_worker,o.body_sha256,s.epoch,c.epoch,r.revision,k.key_epoch,peer.key_epoch,clock_timestamp(),least(l.expires_at,clock_timestamp()+interval '30 seconds'))RETURNING * INTO p;
 RETURN private.saker_federation_permit_view(p);
END $$;
CREATE FUNCTION public.saker_federation_dispatch_resolve_permit(p_worker uuid,p_job uuid,p_lease uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE p private.saker_federation_permits;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 PERFORM 1 FROM private.saker_federation_leases WHERE lease_id=p_lease AND job_id=p_job AND worker_id=p_worker FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Lease identity mismatch' USING ERRCODE='42501';END IF;
 SELECT * INTO p FROM private.saker_federation_permits WHERE lease_id=p_lease;
 IF NOT FOUND THEN RETURN NULL;END IF;RETURN private.saker_federation_permit_view(p);
END $$;
CREATE FUNCTION public.saker_federation_dispatch_cancellations(p_worker uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN
 PERFORM private.saker_federation_dispatch_authorize();IF p_worker IS NULL THEN RAISE EXCEPTION 'Worker required' USING ERRCODE='22023';END IF;
 RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('worker_id',l.worker_id,'job_id',l.job_id,'lease_id',l.lease_id,'permit_id',p.permit_id,'revocation_id',l.cancel_event)ORDER BY l.lease_id)FROM private.saker_federation_leases l LEFT JOIN private.saker_federation_permits p USING(lease_id)WHERE l.worker_id=p_worker AND l.cancel_requested AND l.terminal_outcome IS NULL),'[]'::jsonb);
END $$;
CREATE FUNCTION public.saker_federation_dispatch_finish(p_worker uuid,p_job uuid,p_lease uuid,p_permit uuid,p_outcome text,p_peer_receipt jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE j private.saker_federation_jobs;l private.saker_federation_leases;p private.saker_federation_permits;o private.saker_federation_outbox;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();j:=private.saker_federation_dispatch_job_lock(p_job);
 SELECT * INTO l FROM private.saker_federation_leases WHERE lease_id=p_lease AND job_id=p_job AND worker_id=p_worker FOR UPDATE;
 IF NOT FOUND OR j.current_lease IS DISTINCT FROM p_lease THEN RAISE EXCEPTION 'Lease identity mismatch' USING ERRCODE='42501';END IF;
 IF p_outcome IS NULL OR p_outcome NOT IN('delivered','cancelled_before_send','failed_before_send','uncertain_prior_delivery')THEN RAISE EXCEPTION 'Invalid finish outcome' USING ERRCODE='22023';END IF;
 SELECT * INTO p FROM private.saker_federation_permits WHERE lease_id=p_lease FOR UPDATE;
 IF p.permit_id IS DISTINCT FROM p_permit OR(p.permit_id IS NULL AND p_outcome IN('delivered','uncertain_prior_delivery'))THEN RAISE EXCEPTION 'Permit identity mismatch' USING ERRCODE='42501';END IF;
 SELECT * INTO o FROM private.saker_federation_outbox WHERE(local_actor,activity_id,recipient_actor)=(j.local_actor,j.activity_id,j.recipient_actor);
 IF p_outcome='delivered' THEN
  IF jsonb_typeof(p_peer_receipt)IS DISTINCT FROM 'object'OR NOT p_peer_receipt?&ARRAY['federation_version','actor_id','activity_id','body_sha256','follow_id','state','revision','effect']OR p_peer_receipt-ARRAY['federation_version','actor_id','activity_id','body_sha256','follow_id','state','revision','effect']<>'{}'::jsonb OR p_peer_receipt->'federation_version'IS DISTINCT FROM '1'::jsonb OR p_peer_receipt->>'activity_id'IS DISTINCT FROM j.activity_id OR p_peer_receipt->>'body_sha256'IS DISTINCT FROM o.body_sha256 OR p_peer_receipt->>'actor_id'IS DISTINCT FROM substring(j.recipient_actor FROM '/([^/]+)$')OR p_peer_receipt->>'follow_id'IS DISTINCT FROM COALESCE(o.body_text::jsonb#>>'{object,id}',o.body_text::jsonb->>'id')OR p_peer_receipt->>'state'NOT IN('pending','accepted','rejected','revoked')OR jsonb_typeof(p_peer_receipt->'state')IS DISTINCT FROM 'string'OR p_peer_receipt->>'effect'NOT IN('request','accept','reject','revoke','none')OR jsonb_typeof(p_peer_receipt->'effect')IS DISTINCT FROM 'string'OR NOT private.saker_publication_number(p_peer_receipt->'revision',1000000)OR(p_peer_receipt->>'revision')::numeric<1 THEN RAISE EXCEPTION 'Peer receipt mismatch' USING ERRCODE='22023';END IF;
 ELSIF p_peer_receipt IS NOT NULL THEN RAISE EXCEPTION 'Unexpected peer receipt' USING ERRCODE='22023';END IF;
 IF l.terminal_outcome IS NOT NULL THEN
  IF l.terminal_outcome IS DISTINCT FROM p_outcome OR l.peer_receipt IS DISTINCT FROM p_peer_receipt THEN RAISE EXCEPTION 'Finish outcome conflict' USING ERRCODE='23505';END IF;
 ELSE
  UPDATE private.saker_federation_leases SET terminal_outcome=p_outcome,peer_receipt=p_peer_receipt,finished_at=clock_timestamp()WHERE lease_id=p_lease;
  UPDATE private.saker_federation_permits SET terminal_outcome=p_outcome WHERE lease_id=p_lease;
  UPDATE private.saker_federation_jobs SET state=p_outcome WHERE job_id=p_job;
 END IF;
 RETURN jsonb_build_object('worker_id',p_worker,'job_id',p_job,'lease_id',p_lease,'permit_id',p_permit,'outcome',p_outcome,'cancel_requested',l.cancel_requested);
END $$;
CREATE FUNCTION public.saker_federation_dispatch_retry(p_worker uuid,p_job uuid,p_last_permit uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE j private.saker_federation_jobs;l private.saker_federation_leases;p private.saker_federation_permits;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();j:=private.saker_federation_dispatch_job_lock(p_job);
 SELECT * INTO l FROM private.saker_federation_leases WHERE lease_id=j.current_lease AND job_id=p_job AND worker_id=p_worker FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Joined lease identity required' USING ERRCODE='42501';END IF;
 SELECT * INTO p FROM private.saker_federation_permits WHERE lease_id=l.lease_id;
 IF p.permit_id IS DISTINCT FROM p_last_permit OR l.terminal_outcome IS NULL OR l.terminal_outcome NOT IN('failed_before_send','uncertain_prior_delivery')OR j.cancel_requested OR l.cancel_requested OR j.attempts>=8 THEN RAISE EXCEPTION 'Retry unavailable' USING ERRCODE='42501';END IF;
 UPDATE private.saker_federation_jobs SET state='queued',current_lease=NULL WHERE job_id=p_job;
 RETURN jsonb_build_object('job_id',p_job,'state','queued','attempts',j.attempts,'prior_outcome',l.terminal_outcome);
END $$;

CREATE FUNCTION private.saker_federation_capture_revocation(p_actor uuid,p_request uuid,p_epoch bigint)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE op private.saker_federation_revocations;BEGIN
 SELECT * INTO op FROM private.saker_federation_revocations WHERE local_actor=p_actor AND request_id=p_request;
 IF FOUND THEN RETURN op.revocation_id;END IF;
 INSERT INTO private.saker_federation_revocations(local_actor,request_id,consent_epoch)VALUES(p_actor,p_request,p_epoch)RETURNING * INTO op;
 PERFORM private.saker_federation_cancel_jobs(p_actor,NULL,NULL,op.revocation_id);
 INSERT INTO private.saker_federation_revocation_leases(revocation_id,lease_id,permit_id)
 SELECT op.revocation_id,l.lease_id,p.permit_id FROM private.saker_federation_leases l JOIN private.saker_federation_jobs j USING(job_id) JOIN private.saker_federation_outbox o ON(o.local_actor,o.activity_id,o.recipient_actor)=(j.local_actor,j.activity_id,j.recipient_actor)LEFT JOIN private.saker_federation_permits p USING(lease_id)
 WHERE j.local_actor=p_actor AND o.body_text::jsonb->>'type'<>'Undo' AND(l.terminal_outcome IS NULL OR l.terminal_outcome IN('uncertain_prior_delivery','delivered'));
 RETURN op.revocation_id;
END $$;
-- Preserve the original authentication/CAS/idempotency implementation in a
-- private helper. Public consent(false) and explicit disable share cancellation.
ALTER FUNCTION public.saker_federation_consent(uuid,uuid,uuid,bigint,boolean,integer)SET SCHEMA private;
ALTER FUNCTION private.saker_federation_consent(uuid,uuid,uuid,bigint,boolean,integer)RENAME TO saker_federation_consent_original;
CREATE FUNCTION public.saker_federation_consent(p_owner uuid,p_session uuid,p_request uuid,p_expected_epoch bigint,p_enabled boolean,p_card_revision integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE ack jsonb;c private.saker_federation_consent;BEGIN
 ack:=private.saker_federation_consent_original(p_owner,p_session,p_request,p_expected_epoch,p_enabled,p_card_revision);
 IF NOT p_enabled THEN
  SELECT * INTO c FROM private.saker_federation_consent WHERE actor_id=(ack->>'actor_id')::uuid;
  IF NOT c.enabled AND c.epoch=(ack->>'consent_epoch')::bigint THEN PERFORM private.saker_federation_capture_revocation(c.actor_id,p_request,c.epoch);END IF;
 END IF;RETURN ack;
END $$;
CREATE FUNCTION public.saker_federation_revocation_status(p_owner uuid,p_session uuid,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE actor uuid;op private.saker_federation_revocations;pending bigint;uncertain bigint;delivered bigint;captured bigint;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 actor:=private.saker_federation_authorize(p_owner,p_session);
 SELECT * INTO op FROM private.saker_federation_revocations WHERE local_actor=actor AND request_id=p_request FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Revocation unavailable' USING ERRCODE='P0002';END IF;
 UPDATE private.saker_federation_revocation_leases c SET uncertain_at=COALESCE(c.uncertain_at,clock_timestamp())FROM private.saker_federation_leases l WHERE c.revocation_id=op.revocation_id AND c.lease_id=l.lease_id AND l.terminal_outcome IS NULL AND(clock_timestamp()>op.deadline OR clock_timestamp()>l.expires_at);
 SELECT count(*),count(*)FILTER(WHERE l.terminal_outcome IS NULL AND c.uncertain_at IS NULL),count(*)FILTER(WHERE c.uncertain_at IS NOT NULL OR l.terminal_outcome='uncertain_prior_delivery'),count(*)FILTER(WHERE l.terminal_outcome='delivered')INTO captured,pending,uncertain,delivered FROM private.saker_federation_revocation_leases c JOIN private.saker_federation_leases l USING(lease_id)WHERE c.revocation_id=op.revocation_id;
 RETURN jsonb_build_object('federation_version',1,'request_id',p_request,'revocation_id',op.revocation_id,'actor_id',actor,'consent_epoch',op.consent_epoch,'state',CASE WHEN uncertain>0 THEN 'uncertain_prior_delivery' WHEN pending>0 THEN 'pending' WHEN delivered>0 THEN 'completed_with_delivery' ELSE 'cancelled_before_send' END,'captured_count',captured,'pending_count',pending,'uncertain_count',uncertain,'delivered_count',delivered);
END $$;
CREATE FUNCTION public.saker_federation_disable(p_owner uuid,p_session uuid,p_request uuid,p_expected_epoch bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE actor uuid;revision integer;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 actor:=private.saker_federation_authorize(p_owner,p_session);
 SELECT card_revision INTO revision FROM private.saker_federation_consent WHERE actor_id=actor;
 IF NOT FOUND THEN RAISE EXCEPTION 'Consent unavailable' USING ERRCODE='P0002';END IF;
 PERFORM public.saker_federation_consent(p_owner,p_session,p_request,p_expected_epoch,false,revision);
 RETURN public.saker_federation_revocation_status(p_owner,p_session,p_request);
END $$;
DO $$DECLARE f record;BEGIN
 FOR f IN SELECT p.oid::regprocedure signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE(n.nspname='private'AND(p.proname LIKE 'saker_federation_dispatch_%'OR p.proname IN('saker_federation_queue_job','saker_federation_cancel_jobs','saker_federation_cancel_authority','saker_federation_permit_view','saker_federation_capture_revocation','saker_federation_consent_original')))OR(n.nspname='public'AND(p.proname LIKE 'saker_federation_dispatch_%'OR p.proname IN('saker_federation_consent','saker_federation_disable','saker_federation_revocation_status')))LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch',f.signature);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.saker_federation_dispatch_claim(uuid,integer),public.saker_federation_dispatch_permit(uuid,uuid,uuid),public.saker_federation_dispatch_resolve_permit(uuid,uuid,uuid),public.saker_federation_dispatch_cancellations(uuid),public.saker_federation_dispatch_finish(uuid,uuid,uuid,uuid,text,jsonb),public.saker_federation_dispatch_retry(uuid,uuid,uuid)TO saker_federation_dispatch;
GRANT EXECUTE ON FUNCTION public.saker_federation_consent(uuid,uuid,uuid,bigint,boolean,integer),public.saker_federation_disable(uuid,uuid,uuid,bigint),public.saker_federation_revocation_status(uuid,uuid,uuid)TO saker_federation_executor;
COMMENT ON TABLE private.saker_federation_permits IS 'Pre-transmission authority only; expiry/cancellation cannot recall transmitted bytes. Exact worker join acknowledgement is required for never-sent claims. Unknown/lost ACK retains uncertainty across explicit retries.';
COMMENT ON FUNCTION public.saker_federation_dispatch_retry(uuid,uuid,uuid)IS 'Trusted single-host supervisor attests prior task/process joined before retry; no lease-expiry takeover. Same immutable body, fresh lease/signature, at most eight attempts. Historical uncertain permits remain auditable.';
NOTIFY pgrst,'reload schema';
COMMIT;
