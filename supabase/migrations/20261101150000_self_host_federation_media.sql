-- Publication images could not federate at all: any review with media was refused.
-- Now the exact reviewed manifest travels as frozen attachment metadata, and images
-- are fetched separately, so a withdrawn or revoked image stops being served without
-- rewriting a delivered body.
--
-- Home side: the image is served at `<origin>/federation/media/<post>/<slot>` only
-- while the publication is current and federated. A public one to anyone; a followers
-- one only to a signed, currently accepted follower.
--
-- Recipient side: the delivery process fetches each image through the safe fetch layer
-- and verifies it against the digest the frozen activity names. A cached image is bound
-- to its object: an Update that drops it, a Delete, an actor tombstone or defederation
-- removes the bytes in the same transaction. Each cached copy expires, so a home's later
-- revocation also reaches recipients that never received a Delete.
--
-- Only images in the reviewed manifest can leave, and a Passport result never carries
-- any, because its evidence stays private.
BEGIN;
ALTER FUNCTION private.saker_federation_validate_content(text) RENAME TO saker_federation_validate_content_without_media;
CREATE FUNCTION private.saker_federation_media_url_ok(p_object text,p_slot integer,p_url text)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT p_url=private.saker_federation_origin(p_object)||'/federation/media/'||substring(p_object FROM '/federation/objects/([a-f0-9-]{36})$')||'/'||p_slot::text
$$;
-- The attachment is removed before the unchanged validator runs and put back in the
-- result, so every other rule of the activity is exactly what it was.
CREATE FUNCTION private.saker_federation_validate_content(p_body text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE j jsonb;o jsonb;a jsonb;v_check jsonb;v_slot integer:=0;
BEGIN
 IF p_body IS NULL OR octet_length(p_body)NOT BETWEEN 1 AND 262144 THEN RAISE EXCEPTION 'Invalid federation content';END IF;
 j:=p_body::jsonb;
 o:=CASE WHEN jsonb_typeof(j)='object' THEN j->'object' END;
 IF jsonb_typeof(o)IS DISTINCT FROM 'object' OR NOT o?'attachment' THEN
  RETURN private.saker_federation_validate_content_without_media(p_body);
 END IF;
 IF j->>'type' NOT IN('Create','Update')OR jsonb_typeof(o->'attachment')IS DISTINCT FROM 'array' OR jsonb_array_length(o->'attachment')NOT BETWEEN 1 AND 10
  OR o#>>'{saker:publication,kind}' IS NULL OR o#>>'{saker:publication,kind}'='passport_result' THEN RAISE EXCEPTION 'Invalid federation attachment';END IF;
 FOR a IN SELECT value FROM jsonb_array_elements(o->'attachment')LOOP
  IF NOT COALESCE(jsonb_typeof(a)='object' AND a?&ARRAY['type','mediaType','url','saker:sha256','width','height','saker:byteLength']
   AND a-ARRAY['type','mediaType','url','saker:sha256','width','height','saker:byteLength']='{}'::jsonb
   AND a->'type'='"Image"'::jsonb AND a->'mediaType'='"image/png"'::jsonb
   AND jsonb_typeof(a->'saker:sha256')='string' AND a->>'saker:sha256'~'^[a-f0-9]{64}$'
   AND jsonb_typeof(a->'url')='string' AND private.saker_federation_media_url_ok(o->>'id',v_slot,a->>'url')
   AND private.saker_publication_number(a->'width',1200)AND(a->>'width')::numeric>=1
   AND private.saker_publication_number(a->'height',1200)AND(a->>'height')::numeric>=1
   AND private.saker_publication_number(a->'saker:byteLength',8388608)AND(a->>'saker:byteLength')::numeric>=1,false)THEN RAISE EXCEPTION 'Invalid federation attachment';END IF;
  v_slot:=v_slot+1;
 END LOOP;
 v_check:=private.saker_federation_validate_content_without_media(jsonb_set(j,'{object}',o-'attachment')::text);
 RETURN jsonb_set(v_check,'{activity,object,attachment}',o->'attachment');
END $$;

-- Publishing binds the wire attachments to the exact reviewed manifest, in order.
ALTER FUNCTION public.saker_federation_publish(uuid,uuid,uuid,uuid,text)SET SCHEMA private;
ALTER FUNCTION private.saker_federation_publish(uuid,uuid,uuid,uuid,text)RENAME TO saker_federation_publish_without_media;
CREATE FUNCTION public.saker_federation_publish(p_owner uuid,p_session uuid,p_request uuid,p_post uuid,p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_review text;v_operation uuid;v_wire jsonb;v_expected jsonb;BEGIN
 v_wire:=(p_body::jsonb)#>'{object,attachment}';
 SELECT operation_id INTO v_operation FROM private.saker_publication_operations WHERE owner_id=p_owner AND post_id=p_post;
 IF FOUND THEN
  SELECT c.review_json INTO v_review FROM private.saker_publication_current(p_owner,v_operation)c;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('sha',m.value->>'sha256','width',m.value->'width','height',m.value->'height','bytes',m.value->'byte_length')ORDER BY m.ordinality),'[]'::jsonb)INTO v_expected
  FROM jsonb_array_elements(COALESCE(v_review::jsonb->'media','[]'::jsonb))WITH ORDINALITY m;
  IF v_expected IS DISTINCT FROM COALESCE((SELECT jsonb_agg(jsonb_build_object('sha',a.value->>'saker:sha256','width',a.value->'width','height',a.value->'height','bytes',a.value->'saker:byteLength')ORDER BY a.ordinality)
    FROM jsonb_array_elements(COALESCE(v_wire,'[]'::jsonb))WITH ORDINALITY a),'[]'::jsonb)THEN
   RAISE EXCEPTION 'Publication review mismatch' USING ERRCODE='22023';
  END IF;
 END IF;
 RETURN private.saker_federation_publish_without_media(p_owner,p_session,p_request,p_post,p_body);
END $$;

CREATE TABLE private.saker_federation_remote_media (
 object_uri text NOT NULL REFERENCES private.saker_federation_remote_objects(object_uri)ON DELETE CASCADE,
 slot integer NOT NULL CHECK(slot BETWEEN 0 AND 9),
 url text NOT NULL,
 sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),
 byte_length integer NOT NULL CHECK(byte_length BETWEEN 1 AND 8388608),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN('queued','leased','cached','failed')),
 image_bytes bytea,
 attempts integer NOT NULL DEFAULT 0,
 lease_expires_at timestamptz,
 retry_after timestamptz,
 fetched_at timestamptz,
 expires_at timestamptz,
 PRIMARY KEY(object_uri,slot),
 CHECK((state='cached')=(image_bytes IS NOT NULL)),
 CHECK(image_bytes IS NULL OR octet_length(image_bytes)=byte_length)
);
CREATE INDEX saker_federation_remote_media_queue ON private.saker_federation_remote_media(state,expires_at);
ALTER TABLE private.saker_federation_remote_media ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_federation_remote_media FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch;
COMMENT ON TABLE private.saker_federation_remote_media IS 'Images a remote publication attached, cached for this server''s owners. Bytes go when the object changes, is tombstoned or expires. Removing a copy here says nothing about copies elsewhere.';

CREATE FUNCTION private.saker_federation_remote_media_sync()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_attached jsonb;a record;BEGIN
 IF NEW.tombstoned_at IS NOT NULL THEN
  DELETE FROM private.saker_federation_remote_media WHERE object_uri=NEW.object_uri;
  RETURN NULL;
 END IF;
 v_attached:=COALESCE((NEW.body_text::jsonb)#>'{object,attachment}','[]'::jsonb);
 DELETE FROM private.saker_federation_remote_media m WHERE m.object_uri=NEW.object_uri AND NOT EXISTS(
  SELECT 1 FROM jsonb_array_elements(v_attached)WITH ORDINALITY x WHERE x.ordinality-1=m.slot AND x.value->>'saker:sha256'=m.sha256 AND x.value->>'url'=m.url);
 FOR a IN SELECT x.value,x.ordinality-1 AS slot FROM jsonb_array_elements(v_attached)WITH ORDINALITY x LOOP
  INSERT INTO private.saker_federation_remote_media(object_uri,slot,url,sha256,byte_length)
  VALUES(NEW.object_uri,a.slot,a.value->>'url',a.value->>'saker:sha256',(a.value->>'saker:byteLength')::integer)ON CONFLICT(object_uri,slot)DO NOTHING;
 END LOOP;
 RETURN NULL;
END $$;
CREATE TRIGGER saker_federation_remote_media_sync AFTER INSERT OR UPDATE OF body_text,tombstoned_at ON private.saker_federation_remote_objects FOR EACH ROW EXECUTE FUNCTION private.saker_federation_remote_media_sync();
CREATE FUNCTION private.saker_federation_remote_media_defederated()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN
 DELETE FROM private.saker_federation_remote_media m USING private.saker_federation_remote_objects o WHERE o.object_uri=m.object_uri AND private.saker_federation_origin(o.remote_actor)=NEW.origin;
 RETURN NULL;
END $$;
CREATE TRIGGER saker_federation_remote_media_defederated AFTER INSERT ON private.saker_federation_defederated_origins FOR EACH ROW EXECUTE FUNCTION private.saker_federation_remote_media_defederated();

-- Home: one image of one current publication. p_reader is the signature-verified
-- remote actor, or NULL for an unsigned request.
CREATE FUNCTION public.saker_federation_media_source(p_post uuid,p_slot integer,p_reader text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_consent private.saker_federation_publication_consent;v_owner uuid;v_operation uuid;v_edit uuid;v_review text;v_review_sha text;v_manifest jsonb;v_home text;v_hex bytea;BEGIN
 PERFORM private.saker_federation_executor();
 SELECT canonical_origin INTO v_home FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 SELECT * INTO v_consent FROM private.saker_federation_publication_consent WHERE post_id=p_post;
 IF NOT FOUND THEN RAISE EXCEPTION 'Federation media unavailable' USING ERRCODE='P0002';END IF;
 IF v_consent.state<>'published' THEN RETURN jsonb_build_object('state','gone');END IF;
 -- A disabled, banned or deleted owner serves nothing, as with the object itself. Refused
 -- rather than gone, because enabling again must not need every recipient to start over.
 BEGIN PERFORM private.saker_federation_policy(v_consent.actor_id,false);EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE 'P0002' THEN RETURN jsonb_build_object('state','refused');END;
 SELECT owner_id,operation_id INTO v_owner,v_operation FROM private.saker_publication_operations WHERE post_id=p_post;
 SELECT c.review_json,c.review_sha256,c.edit_operation_id INTO v_review,v_review_sha,v_edit FROM private.saker_publication_current(v_owner,v_operation)c;
 -- A local withdrawal or moderation action ends it here too.
 IF NOT FOUND THEN RETURN jsonb_build_object('state','gone');END IF;
 -- The consent names one exact review. A later local edit, which can be private or carry
 -- a new image, has not been consented to, so nothing leaves until the owner does.
 IF v_review_sha IS DISTINCT FROM v_consent.review_sha256 THEN RETURN jsonb_build_object('state','refused');END IF;
 v_manifest:=v_review::jsonb->'media'->p_slot;
 IF v_manifest IS NULL THEN RETURN jsonb_build_object('state','gone');END IF;
 IF v_consent.audience<>'public' THEN
  IF p_reader IS NULL THEN RETURN jsonb_build_object('state','signature_required');END IF;
  IF NOT private.saker_federation_follows(v_consent.actor_id,p_reader,v_home||'/federation/actors/'||v_consent.actor_id::text)THEN RETURN jsonb_build_object('state','refused');END IF;
 END IF;
 IF p_reader IS NOT NULL AND private.saker_federation_refused(v_consent.actor_id,p_reader)THEN RETURN jsonb_build_object('state','refused');END IF;
 -- An edited review keeps its images with the edit.
 IF v_edit IS NOT NULL THEN
  SELECT a.image_bytes INTO v_hex FROM private.saker_publication_edit_assets a WHERE a.owner_id=v_owner AND a.operation_id=v_edit AND a.slot=p_slot AND a.sha256=v_manifest->>'sha256' AND a.image_bytes IS NOT NULL;
 ELSE
  SELECT a.image_bytes INTO v_hex FROM private.saker_publication_assets a WHERE a.owner_id=v_owner AND a.operation_id=v_operation AND a.sha256=v_manifest->>'sha256' AND a.image_bytes IS NOT NULL LIMIT 1;
 END IF;
 IF v_hex IS NULL THEN RETURN jsonb_build_object('state','gone');END IF;
 RETURN jsonb_build_object('state','available','audience',v_consent.audience,'sha256',v_manifest->>'sha256','image_base64',translate(encode(v_hex,'base64'),E'\n',''));
END $$;

-- Recipient: what to fetch next, and which local actor may sign for followers-only.
CREATE FUNCTION public.saker_federation_media_claim(p_limit integer DEFAULT 4)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE r record;v_rows jsonb:='[]'::jsonb;v_reader record;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 16 THEN RAISE EXCEPTION 'Invalid limit' USING ERRCODE='22023';END IF;
 FOR r IN SELECT m.object_uri,m.slot,m.url,m.sha256,m.byte_length,o.audience,o.remote_actor FROM private.saker_federation_remote_media m JOIN private.saker_federation_remote_objects o USING(object_uri)
  WHERE o.tombstoned_at IS NULL AND(m.retry_after IS NULL OR m.retry_after<=clock_timestamp())
   AND(m.state='queued' OR(m.state='leased' AND m.lease_expires_at<=clock_timestamp())OR(m.state='cached' AND m.expires_at<=clock_timestamp()))
   -- An image nobody here can read waits, without using up a slot, unless a copy has to go.
   AND(o.audience='public' OR m.state='cached' OR EXISTS(SELECT 1 FROM private.saker_federation_relationships rel JOIN private.saker_federation_local_keys k ON k.actor_id=rel.local_actor AND k.enabled WHERE rel.state='accepted' AND rel.original_follow->>'object'=o.remote_actor))
  ORDER BY m.fetched_at NULLS FIRST,m.object_uri,m.slot LIMIT p_limit FOR UPDATE OF m SKIP LOCKED LOOP
  -- Only a live delivery to a local actor who still follows can read followers-only.
  SELECT rel.local_actor,k.key_id,k.key_epoch INTO v_reader FROM private.saker_federation_relationships rel JOIN private.saker_federation_local_keys k ON k.actor_id=rel.local_actor AND k.enabled
  WHERE rel.state='accepted' AND rel.original_follow->>'object'=r.remote_actor LIMIT 1;
  -- With no reader left it can never be refreshed, so an expired copy goes now. A later
  -- follower queues it again from the digest the object still names.
  IF r.audience<>'public' AND v_reader.local_actor IS NULL THEN
   UPDATE private.saker_federation_remote_media SET state='queued',image_bytes=NULL,fetched_at=NULL,expires_at=NULL WHERE object_uri=r.object_uri AND slot=r.slot AND state='cached';
   CONTINUE;
  END IF;
  UPDATE private.saker_federation_remote_media SET state=CASE WHEN state='cached' THEN 'cached' ELSE 'leased' END,lease_expires_at=clock_timestamp()+interval '2 minutes',retry_after=CASE WHEN state='cached' THEN clock_timestamp()+interval '2 minutes' ELSE retry_after END WHERE object_uri=r.object_uri AND slot=r.slot;
  v_rows:=v_rows||jsonb_build_array(jsonb_build_object('object_uri',r.object_uri,'slot',r.slot,'url',r.url,'sha256',r.sha256,'byte_length',r.byte_length,'audience',r.audience,
   'reader_actor',v_reader.local_actor,'reader_key_id',v_reader.key_id,'reader_key_epoch',v_reader.key_epoch));
 END LOOP;
 RETURN v_rows;
END $$;
CREATE FUNCTION public.saker_federation_media_store(p_object text,p_slot integer,p_sha256 text,p_image_base64 text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_bytes bytea;v_row private.saker_federation_remote_media;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 SELECT * INTO v_row FROM private.saker_federation_remote_media WHERE object_uri=p_object AND slot=p_slot FOR UPDATE;
 -- Withdrawn while the fetch ran: the row went with it, and nothing is stored.
 IF NOT FOUND THEN RETURN jsonb_build_object('stored',false);END IF;
 v_bytes:=decode(p_image_base64,'base64');
 IF v_row.sha256 IS DISTINCT FROM p_sha256 OR encode(extensions.digest(v_bytes,'sha256'),'hex')IS DISTINCT FROM v_row.sha256 THEN RAISE EXCEPTION 'Federation media digest mismatch' USING ERRCODE='22023';END IF;
 UPDATE private.saker_federation_remote_media SET state='cached',image_bytes=v_bytes,attempts=0,lease_expires_at=NULL,retry_after=NULL,fetched_at=clock_timestamp(),expires_at=clock_timestamp()+interval '7 days' WHERE object_uri=p_object AND slot=p_slot;
 RETURN jsonb_build_object('stored',true);
END $$;
-- `gone` is the home's own answer, so any cached copy goes at once. Anything else
-- backs off, and a copy past its expiry is dropped rather than served.
CREATE FUNCTION public.saker_federation_media_failed(p_object text,p_slot integer,p_gone boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_attempts integer;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 UPDATE private.saker_federation_remote_media SET attempts=attempts+1,lease_expires_at=NULL,
  state=CASE WHEN p_gone OR attempts+1>=5 THEN 'failed' WHEN expires_at IS NOT NULL AND expires_at<=clock_timestamp()THEN 'queued' WHEN state='cached' THEN 'cached' ELSE 'queued' END,
  image_bytes=CASE WHEN p_gone OR attempts+1>=5 OR(expires_at IS NOT NULL AND expires_at<=clock_timestamp())THEN NULL ELSE image_bytes END,
  retry_after=clock_timestamp()+LEAST(interval '1 minute'*power(2,attempts),interval '6 hours')
  WHERE object_uri=p_object AND slot=p_slot RETURNING attempts INTO v_attempts;
 RETURN jsonb_build_object('attempts',v_attempts);
END $$;

-- Owner: the same visibility rule as reading the object itself.
CREATE FUNCTION public.saker_federation_remote_media_read(p_owner uuid,p_session uuid,p_object text,p_slot integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_actor uuid;v_row private.saker_federation_remote_media;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 IF NOT COALESCE(private.saker_federation_uri(p_object),false)OR p_slot IS NULL OR p_slot NOT BETWEEN 0 AND 9 THEN RAISE EXCEPTION 'Invalid federation media' USING ERRCODE='22023';END IF;
 IF NOT private.saker_federation_visible(v_actor,p_object)THEN RAISE EXCEPTION 'Federation media unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO v_row FROM private.saker_federation_remote_media WHERE object_uri=p_object AND slot=p_slot;
 IF NOT FOUND THEN RAISE EXCEPTION 'Federation media unavailable' USING ERRCODE='P0002';END IF;
 IF v_row.state<>'cached' OR v_row.expires_at<=clock_timestamp()THEN RETURN jsonb_build_object('state','pending');END IF;
 RETURN jsonb_build_object('state','available','sha256',v_row.sha256,'image_base64',translate(encode(v_row.image_bytes,'base64'),E'\n',''));
END $$;

DO $$DECLARE f text;BEGIN
 FOREACH f IN ARRAY ARRAY['private.saker_federation_media_url_ok(text,integer,text)','private.saker_federation_validate_content(text)','private.saker_federation_validate_content_without_media(text)','private.saker_federation_publish_without_media(uuid,uuid,uuid,uuid,text)','public.saker_federation_publish(uuid,uuid,uuid,uuid,text)','private.saker_federation_remote_media_sync()','private.saker_federation_remote_media_defederated()','public.saker_federation_media_source(uuid,integer,text)','public.saker_federation_media_claim(integer)','public.saker_federation_media_store(text,integer,text,text)','public.saker_federation_media_failed(text,integer,boolean)','public.saker_federation_remote_media_read(uuid,uuid,text,integer)']LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.saker_federation_publish(uuid,uuid,uuid,uuid,text),public.saker_federation_media_source(uuid,integer,text),public.saker_federation_remote_media_read(uuid,uuid,text,integer)TO saker_federation_executor;
GRANT EXECUTE ON FUNCTION public.saker_federation_media_claim(integer),public.saker_federation_media_store(text,integer,text,text),public.saker_federation_media_failed(text,integer,boolean)TO saker_federation_dispatch;
COMMIT;
