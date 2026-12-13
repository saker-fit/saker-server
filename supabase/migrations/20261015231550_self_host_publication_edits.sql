-- Local synthetic forward contract: immutable reviewed edits and explicit v2 reads.
-- Original consent/ACKs stay historical; no production or federation activation.
BEGIN;
ALTER TABLE private.saker_publication_operations
 ADD COLUMN content_revision integer NOT NULL DEFAULT 1 CHECK(content_revision BETWEEN 1 AND 2147483647),
 ADD COLUMN current_edit_operation_id uuid,
 ADD COLUMN withdrawal_revision bigint;
UPDATE private.saker_publication_operations SET withdrawal_revision=2 WHERE withdrawn_at IS NOT NULL;
ALTER TABLE private.saker_publication_operations
 ADD CONSTRAINT saker_publication_current_pointer CHECK(current_edit_operation_id IS NOT NULL OR content_revision=1),
 ADD CONSTRAINT saker_publication_withdrawal_revision CHECK((withdrawn_at IS NULL)=(withdrawal_revision IS NULL) AND(withdrawal_revision IS NULL OR withdrawal_revision=content_revision::bigint+1));
CREATE TABLE private.saker_publication_edits(
 owner_id uuid NOT NULL,
 operation_id uuid NOT NULL,
 original_operation_id uuid NOT NULL,
 expected_revision integer NOT NULL CHECK(expected_revision BETWEEN 1 AND 2147483646),
 review_json text NOT NULL CHECK(octet_length(review_json) BETWEEN 1 AND 262144),
 review_sha256 text NOT NULL CHECK(review_sha256 ~ '^[0-9a-f]{64}$'),
 audience text NOT NULL CHECK(audience IN('private','followers','public')),
 state text NOT NULL DEFAULT 'prepared' CHECK(state IN('prepared','published')),
 committed_revision integer,
 created_at timestamptz NOT NULL DEFAULT now(),
 committed_at timestamptz,
 PRIMARY KEY(owner_id,operation_id),
 FOREIGN KEY(owner_id,original_operation_id) REFERENCES private.saker_publication_operations(owner_id,operation_id) ON DELETE CASCADE,
 UNIQUE(owner_id,original_operation_id,operation_id,committed_revision),
 CHECK((state='prepared' AND committed_revision IS NULL AND committed_at IS NULL) OR(state='published' AND committed_revision IS NOT NULL AND committed_revision=expected_revision+1 AND committed_at IS NOT NULL))
);
ALTER TABLE private.saker_publication_operations ADD CONSTRAINT saker_publication_current_edit
 FOREIGN KEY(owner_id,operation_id,current_edit_operation_id,content_revision)
 REFERENCES private.saker_publication_edits(owner_id,original_operation_id,operation_id,committed_revision)
 DEFERRABLE INITIALLY DEFERRED;
CREATE TABLE private.saker_publication_edit_assets(
 asset_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),owner_id uuid NOT NULL,operation_id uuid NOT NULL,
 slot integer NOT NULL CHECK(slot BETWEEN 0 AND 9),width integer NOT NULL CHECK(width BETWEEN 1 AND 1200),height integer NOT NULL CHECK(height BETWEEN 1 AND 1200),
 byte_length integer NOT NULL CHECK(byte_length BETWEEN 1 AND 8388608),sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),image_bytes bytea,
 FOREIGN KEY(owner_id,operation_id) REFERENCES private.saker_publication_edits(owner_id,operation_id) ON DELETE CASCADE,
 UNIQUE(owner_id,operation_id,slot),CHECK(image_bytes IS NULL OR(octet_length(image_bytes)=byte_length AND encode(extensions.digest(image_bytes,'sha256'),'hex')=sha256))
);
ALTER TABLE private.saker_publication_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.saker_publication_edit_assets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_edits,private.saker_publication_edit_assets FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
COMMENT ON TABLE private.saker_publication_edits IS 'Detached exact reviewed edits, immutable historical ACKs. Only a current-head CAS publishes; original post/actor/receipt remain unchanged.';
COMMENT ON COLUMN private.saker_publication_operations.content_revision IS 'Current content revision; independent of original consent and moderation revision. Do not expose old content for an edited head.';
COMMENT ON COLUMN private.saker_publication_operations.withdrawal_revision IS 'True terminal revision, content head plus one. The old v1 withdrawal ACK keeps its historical wire shape.';
CREATE FUNCTION private.saker_publication_current(p_author uuid,p_operation uuid)
RETURNS TABLE(review_json text,review_sha256 text,audience text,content_revision integer,edit_operation_id uuid,updated_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT o.review_json,o.review_sha256,o.audience,o.content_revision,NULL::uuid,o.published_at
 FROM private.saker_publication_operations o WHERE o.owner_id=p_author AND o.operation_id=p_operation
 AND o.state='published' AND o.consent_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible'
 AND o.current_edit_operation_id IS NULL AND o.content_revision=1
 UNION ALL
 SELECT e.review_json,e.review_sha256,e.audience,e.committed_revision,e.operation_id,e.committed_at
 FROM private.saker_publication_operations o JOIN private.saker_publication_edits e
 ON e.owner_id=o.owner_id AND e.original_operation_id=o.operation_id AND e.operation_id=o.current_edit_operation_id AND e.committed_revision=o.content_revision
 WHERE o.owner_id=p_author AND o.operation_id=p_operation AND o.state='published' AND o.consent_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND e.state='published';
$$;
CREATE FUNCTION private.saker_publication_edit_receipt(p_owner uuid,p_operation uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('publication_edit_version',1,'operation_id',e.operation_id,'post_id',o.post_id,'actor_id',a.actor_id,
 'expected_revision',e.expected_revision,'publication_revision',e.committed_revision,'review_sha256',e.review_sha256,'visibility',e.audience,'state',e.state,
 'committed_at',CASE WHEN e.committed_at IS NOT NULL THEN to_char(e.committed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
 'media',COALESCE((SELECT jsonb_agg(jsonb_build_object('asset_id',m.asset_id,'uploaded',m.image_bytes IS NOT NULL,'mime_type','image/png','width',m.width,'height',m.height,'byte_length',m.byte_length,'sha256',m.sha256) ORDER BY m.slot)
 FROM private.saker_publication_edit_assets m WHERE m.owner_id=e.owner_id AND m.operation_id=e.operation_id),'[]'::jsonb))
 FROM private.saker_publication_edits e JOIN private.saker_publication_operations o ON o.owner_id=e.owner_id AND o.operation_id=e.original_operation_id
 JOIN private.saker_publication_actors a ON a.owner_id=e.owner_id WHERE e.owner_id=p_owner AND e.operation_id=p_operation;
$$;
CREATE FUNCTION private.saker_publication_reserve(p_owner uuid,p_review jsonb)
RETURNS void LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 -- Caller already holds the original actor admission lock. Both creation paths
 -- must share this ceiling; otherwise new originals could bypass edit storage.
 IF(SELECT count(*) FROM private.saker_publication_operations WHERE owner_id=p_owner)+(SELECT count(*) FROM private.saker_publication_edits WHERE owner_id=p_owner)>=2048 OR
 (SELECT count(*) FROM private.saker_publication_operations WHERE owner_id=p_owner AND state='prepared')+(SELECT count(*) FROM private.saker_publication_edits e JOIN private.saker_publication_operations o ON o.owner_id=e.owner_id AND o.operation_id=e.original_operation_id WHERE e.owner_id=p_owner AND e.state='prepared' AND o.state='published' AND o.withdrawn_at IS NULL AND o.content_revision=e.expected_revision)>=32 OR
 COALESCE((SELECT sum(byte_length) FROM private.saker_publication_assets WHERE owner_id=p_owner),0)+COALESCE((SELECT sum(byte_length) FROM private.saker_publication_edit_assets WHERE owner_id=p_owner),0)+COALESCE((SELECT sum((value->>'byte_length')::numeric::bigint) FROM jsonb_array_elements(p_review->'media')),0)>536870912
 THEN RAISE EXCEPTION 'Publication quota exceeded' USING ERRCODE='54000';END IF;
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_prepare(p_owner uuid,p_session uuid,p_operation uuid,p_review text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE reviewed jsonb; prior private.saker_publication_operations; item jsonb; ordinal bigint; hash text;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_operation IS NULL OR p_operation::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid publication operation' USING ERRCODE='22023'; END IF;
  reviewed := private.saker_publication_validate(p_review);
  hash := encode(extensions.digest(convert_to(p_review,'UTF8'),'sha256'),'hex');
  INSERT INTO private.saker_publication_actors(owner_id) VALUES(p_owner) ON CONFLICT(owner_id) DO NOTHING;
  PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
  SELECT * INTO prior FROM private.saker_publication_operations WHERE owner_id=p_owner AND operation_id=p_operation FOR UPDATE;
  IF FOUND THEN
    IF prior.review_json <> p_review OR prior.review_sha256 <> hash THEN RAISE EXCEPTION 'Publication conflict' USING ERRCODE='23505'; END IF;
    RETURN private.saker_publication_receipt(p_owner,p_operation);
  END IF;
  PERFORM private.saker_publication_reserve(p_owner,reviewed);
  INSERT INTO private.saker_publication_operations(owner_id,operation_id,review_json,review_sha256,audience)
    VALUES(p_owner,p_operation,p_review,hash,reviewed->>'audience');
  FOR item,ordinal IN SELECT value, ordinality FROM jsonb_array_elements(reviewed->'media') WITH ORDINALITY LOOP
    INSERT INTO private.saker_publication_assets(owner_id,operation_id,slot,width,height,byte_length,sha256)
      VALUES(p_owner,p_operation,ordinal-1,(item->>'width')::numeric::integer,(item->>'height')::numeric::integer,(item->>'byte_length')::numeric::integer,item->>'sha256');
  END LOOP;
  RETURN private.saker_publication_receipt(p_owner,p_operation);
END $$;


CREATE FUNCTION public.saker_publication_edit_prepare(p_owner uuid,p_session uuid,p_operation uuid,p_post uuid,p_expected integer,p_review text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE original private.saker_publication_operations;prior private.saker_publication_edits;reviewed jsonb;hash text;item jsonb;ordinal bigint;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_operation IS NULL OR p_operation::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_post IS NULL OR p_expected IS NULL OR p_expected NOT BETWEEN 1 AND 2147483646 THEN RAISE EXCEPTION 'Invalid publication edit' USING ERRCODE='22023';END IF;
 reviewed:=private.saker_publication_validate(p_review);hash:=encode(extensions.digest(convert_to(p_review,'UTF8'),'sha256'),'hex');
 PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 SELECT * INTO original FROM private.saker_publication_operations WHERE owner_id=p_owner AND post_id=p_post FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO prior FROM private.saker_publication_edits WHERE owner_id=p_owner AND operation_id=p_operation FOR UPDATE;
 IF FOUND THEN
  IF prior.original_operation_id IS DISTINCT FROM original.operation_id OR prior.expected_revision IS DISTINCT FROM p_expected OR prior.review_json IS DISTINCT FROM p_review OR prior.review_sha256 IS DISTINCT FROM hash THEN RAISE EXCEPTION 'Publication edit conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_edit_receipt(p_owner,p_operation);
 END IF;
 IF original.state IS DISTINCT FROM 'published' OR original.withdrawn_at IS NOT NULL OR original.moderation_state IS DISTINCT FROM 'visible' THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 IF original.content_revision IS DISTINCT FROM p_expected OR original.review_json::jsonb#>>'{projection,kind}' IS DISTINCT FROM reviewed#>>'{projection,kind}' THEN RAISE EXCEPTION 'Publication edit conflict' USING ERRCODE='23505';END IF;
 PERFORM private.saker_publication_reserve(p_owner,reviewed);
 INSERT INTO private.saker_publication_edits(owner_id,operation_id,original_operation_id,expected_revision,review_json,review_sha256,audience)
 VALUES(p_owner,p_operation,original.operation_id,p_expected,p_review,hash,reviewed->>'audience');
 FOR item,ordinal IN SELECT value,ordinality FROM jsonb_array_elements(reviewed->'media') WITH ORDINALITY LOOP
  INSERT INTO private.saker_publication_edit_assets(owner_id,operation_id,slot,width,height,byte_length,sha256)
  VALUES(p_owner,p_operation,ordinal-1,(item->>'width')::numeric::integer,(item->>'height')::numeric::integer,(item->>'byte_length')::numeric::integer,item->>'sha256');
 END LOOP;
 RETURN private.saker_publication_edit_receipt(p_owner,p_operation);
END $$;
CREATE FUNCTION public.saker_publication_edit_status(p_owner uuid,p_session uuid,p_operation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 result:=private.saker_publication_edit_receipt(p_owner,p_operation);
 IF result IS NULL THEN RAISE EXCEPTION 'Publication edit unavailable' USING ERRCODE='P0002';END IF;RETURN result;
END $$;
CREATE FUNCTION public.saker_publication_edit_put_image(p_owner uuid,p_session uuid,p_operation uuid,p_index integer,p_image_hex text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE original private.saker_publication_operations;edit private.saker_publication_edits;asset private.saker_publication_edit_assets;bytes bytea;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 -- Same stable-post then edit lock order as commit/withdrawal/moderation.
 SELECT o.* INTO original FROM private.saker_publication_operations o JOIN private.saker_publication_edits e
 ON e.owner_id=o.owner_id AND e.original_operation_id=o.operation_id WHERE e.owner_id=p_owner AND e.operation_id=p_operation FOR UPDATE OF o;
 IF NOT FOUND THEN RAISE EXCEPTION 'Publication edit unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO edit FROM private.saker_publication_edits WHERE owner_id=p_owner AND operation_id=p_operation FOR UPDATE;
 SELECT * INTO asset FROM private.saker_publication_edit_assets WHERE owner_id=p_owner AND operation_id=p_operation AND slot=p_index;
 IF NOT FOUND OR p_image_hex IS NULL OR length(p_image_hex)<>asset.byte_length*2 OR p_image_hex !~ '^[0-9a-f]+$' THEN RAISE EXCEPTION 'Invalid publication asset' USING ERRCODE='22023';END IF;
 bytes:=decode(p_image_hex,'hex');
 IF encode(extensions.digest(bytes,'sha256'),'hex') IS DISTINCT FROM asset.sha256 OR(asset.image_bytes IS NOT NULL AND asset.image_bytes IS DISTINCT FROM bytes) THEN RAISE EXCEPTION 'Invalid publication asset' USING ERRCODE='22023';END IF;
 -- Retained exact image replay is historical ACK recovery, never head movement.
 IF asset.image_bytes IS NOT NULL THEN RETURN private.saker_publication_edit_receipt(p_owner,p_operation);END IF;
 IF edit.state IS DISTINCT FROM 'prepared' OR original.state IS DISTINCT FROM 'published' OR original.withdrawn_at IS NOT NULL OR original.moderation_state IS DISTINCT FROM 'visible' THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 IF original.content_revision IS DISTINCT FROM edit.expected_revision THEN RAISE EXCEPTION 'Publication edit conflict' USING ERRCODE='23505';END IF;
 UPDATE private.saker_publication_edit_assets SET image_bytes=bytes WHERE asset_id=asset.asset_id AND image_bytes IS NULL;
 RETURN private.saker_publication_edit_receipt(p_owner,p_operation);
END $$;
CREATE FUNCTION public.saker_publication_edit_commit(p_owner uuid,p_session uuid,p_operation uuid,p_post uuid,p_expected integer,p_review text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE original private.saker_publication_operations;edit private.saker_publication_edits;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 SELECT * INTO original FROM private.saker_publication_operations WHERE owner_id=p_owner AND post_id=p_post FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO edit FROM private.saker_publication_edits WHERE owner_id=p_owner AND operation_id=p_operation FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Publication edit unavailable' USING ERRCODE='P0002';END IF;
 IF edit.original_operation_id IS DISTINCT FROM original.operation_id OR edit.expected_revision IS DISTINCT FROM p_expected OR edit.review_json IS DISTINCT FROM p_review THEN RAISE EXCEPTION 'Publication edit conflict' USING ERRCODE='23505';END IF;
 -- Historical exact ACK precedes live-head/CAS checks, so a retry cannot roll back
 -- a newer head, unhide moderation or resurrect a withdrawn publication.
 IF edit.state='published' THEN RETURN private.saker_publication_edit_receipt(p_owner,p_operation);END IF;
 IF original.state IS DISTINCT FROM 'published' OR original.withdrawn_at IS NOT NULL OR original.moderation_state IS DISTINCT FROM 'visible' THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 IF original.content_revision IS DISTINCT FROM p_expected OR EXISTS(SELECT 1 FROM private.saker_publication_edit_assets WHERE owner_id=p_owner AND operation_id=p_operation AND image_bytes IS NULL) THEN RAISE EXCEPTION 'Publication edit conflict' USING ERRCODE='23505';END IF;
 UPDATE private.saker_publication_edits SET state='published',committed_revision=expected_revision+1,committed_at=date_trunc('milliseconds',clock_timestamp()) WHERE owner_id=p_owner AND operation_id=p_operation;
 UPDATE private.saker_publication_operations SET current_edit_operation_id=p_operation,content_revision=p_expected+1 WHERE owner_id=p_owner AND post_id=p_post;
 RETURN private.saker_publication_edit_receipt(p_owner,p_operation);
END $$;

-- Legacy v1 retains its exact shape only for never-edited objects.

CREATE OR REPLACE FUNCTION public.saker_routine_templates(p_owner uuid,p_session uuid,p_actor uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb; boundary_time timestamptz; boundary_id uuid;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_actor IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid template request' USING ERRCODE='22023';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT o.published_at,o.post_id INTO boundary_time,boundary_id
    FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
    WHERE a.actor_id=p_actor AND o.post_id=p_before AND o.state='published' AND o.current_edit_operation_id IS NULL AND o.content_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible'
      AND o.consent_revision=1 AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
      AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience);
    IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  END IF;
  SELECT COALESCE(jsonb_agg(item ORDER BY published_at DESC,post_id DESC),'[]'::jsonb) INTO result
  FROM (
    SELECT o.published_at,o.post_id,jsonb_strip_nulls(jsonb_build_object(
      'template_read_version',1,'actor_id',a.actor_id,'post_id',o.post_id,
      'publication_revision',o.consent_revision,
      'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'audience',o.audience,'title',o.review_json::jsonb->'projection'->'title',
      'exercise_count',jsonb_array_length(o.review_json::jsonb->'projection'->'exercises'))) AS item
    FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
    WHERE a.actor_id=p_actor AND o.state='published' AND o.current_edit_operation_id IS NULL AND o.content_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
      AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
      AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience)
      AND (p_before IS NULL OR (o.published_at,o.post_id)<(boundary_time,boundary_id))
    ORDER BY o.published_at DESC,o.post_id DESC LIMIT p_limit
  ) page;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_routine_template(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid template request' USING ERRCODE='22023'; END IF;
  SELECT jsonb_build_object('template_read_version',1,'actor_id',a.actor_id,'post_id',o.post_id,
    'publication_revision',o.consent_revision,
    'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'audience',o.audience,'projection',o.review_json::jsonb->'projection') INTO result
  FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
  WHERE o.post_id=p_post AND o.state='published' AND o.current_edit_operation_id IS NULL AND o.content_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
    AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
    AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience);
  IF NOT FOUND THEN RAISE EXCEPTION 'Template unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_routine_template_actor(p_owner uuid,p_session uuid,p_profile uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_profile IS NULL THEN
    RAISE EXCEPTION 'Invalid template profile' USING ERRCODE='22023';
  END IF;
  SELECT a.actor_id INTO actor
  FROM private.saker_publication_actors a
  WHERE a.owner_id=p_profile
    AND EXISTS (SELECT 1 FROM public.user_profiles WHERE id=p_profile)
    AND EXISTS (SELECT 1 FROM private.saker_publication_operations o
      WHERE o.owner_id=a.owner_id AND o.state='published' AND o.current_edit_operation_id IS NULL AND o.content_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
        AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
        AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience));
  RETURN jsonb_build_object('actor_lookup_version',1,'profile_user_id',p_profile,'actor_id',actor);
END $$;

CREATE OR REPLACE FUNCTION private.saker_publication_view(p_author uuid,p_operation uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('publication_read_version',1,'actor_id',a.actor_id,
    'post_id',o.post_id,'publication_revision',o.consent_revision,
    'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'audience',o.audience,'caption',o.review_json::jsonb->'caption',
    'projection',o.review_json::jsonb->'projection',
    'media',COALESCE((SELECT jsonb_agg(jsonb_build_object('asset_id',m.asset_id,'slot',m.slot,
      'mime_type','image/png','width',m.width,'height',m.height,'byte_length',m.byte_length,'sha256',m.sha256) ORDER BY m.slot)
      FROM private.saker_publication_assets m WHERE m.owner_id=o.owner_id
        AND m.operation_id=o.operation_id AND m.image_bytes IS NOT NULL),'[]'::jsonb))
  FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
  WHERE o.owner_id=p_author AND o.operation_id=p_operation AND o.state='published' AND o.current_edit_operation_id IS NULL AND o.content_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible'
    AND o.consent_revision=1 AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template');
$$;

CREATE OR REPLACE FUNCTION public.saker_profile_publications(p_owner uuid,p_session uuid,p_profile uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb; boundary_time timestamptz; boundary_id uuid; candidate_count integer; admitted_count integer;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_profile IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid publication request' USING ERRCODE='22023';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT o.published_at,o.post_id INTO boundary_time,boundary_id
    FROM private.saker_publication_operations o
    WHERE o.owner_id=p_profile AND o.post_id=p_before AND o.state='published' AND o.current_edit_operation_id IS NULL AND o.content_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible'
      AND o.consent_revision=1 AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
      AND private.saker_publication_visible(p_owner,o.owner_id,o.audience);
    IF NOT FOUND THEN
      RETURN jsonb_build_object('publication_read_version',1,'profile_user_id',p_profile,'items','[]'::jsonb,'next_before',NULL);
    END IF;
  END IF;
  -- Full approved projections have a byte budget as well as a row budget. A
  -- short page can retain a cursor; clients must not infer completion by count.
  WITH candidates AS MATERIALIZED (
    SELECT o.published_at,o.post_id,private.saker_publication_view(o.owner_id,o.operation_id) AS item
    FROM private.saker_publication_operations o
    WHERE o.owner_id=p_profile AND o.state='published' AND o.current_edit_operation_id IS NULL AND o.content_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
      AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
      AND private.saker_publication_visible(p_owner,o.owner_id,o.audience)
      AND (p_before IS NULL OR (o.published_at,o.post_id)<(boundary_time,boundary_id))
    ORDER BY o.published_at DESC,o.post_id DESC LIMIT p_limit
  ), budgeted AS (
    SELECT *,sum(octet_length(item::text)) OVER (ORDER BY published_at DESC,post_id DESC) AS bytes
    FROM candidates
  ), admitted AS (
    SELECT * FROM budgeted WHERE bytes<=524288
  )
  SELECT jsonb_build_object('publication_read_version',1,'profile_user_id',p_profile,
    'items',COALESCE((SELECT jsonb_agg(item ORDER BY published_at DESC,post_id DESC) FROM admitted),'[]'::jsonb),
    'next_before',CASE WHEN (SELECT count(*) FROM candidates)=p_limit
        OR EXISTS (SELECT 1 FROM budgeted WHERE bytes>524288)
      THEN (SELECT post_id FROM admitted ORDER BY published_at,post_id LIMIT 1) ELSE NULL END)
    ,(SELECT count(*) FROM candidates),(SELECT count(*) FROM admitted)
  INTO result,candidate_count,admitted_count;
  IF candidate_count>0 AND admitted_count=0 THEN
    -- Compact valid JSON can expand when jsonb renders extreme numeric exponents.
    -- No visible first item may silently turn into a completed empty page.
    RAISE EXCEPTION 'Publication projection exceeds recipient budget' USING ERRCODE='54000';
  END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_read(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid publication request' USING ERRCODE='22023'; END IF;
  SELECT private.saker_publication_view(o.owner_id,o.operation_id) INTO result
  FROM private.saker_publication_operations o
  WHERE o.post_id=p_post AND o.state='published' AND o.current_edit_operation_id IS NULL AND o.content_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
    AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
    AND private.saker_publication_visible(p_owner,o.owner_id,o.audience);
  IF result IS NULL THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_asset_read(p_owner uuid,p_session uuid,p_post uuid,p_asset uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_post IS NULL OR p_asset IS NULL THEN RAISE EXCEPTION 'Invalid publication request' USING ERRCODE='22023'; END IF;
  SELECT jsonb_build_object('publication_read_version',1,'actor_id',a.actor_id,
    'post_id',o.post_id,'publication_revision',o.consent_revision,'asset_id',m.asset_id,
    'slot',m.slot,'mime_type','image/png','width',m.width,'height',m.height,
    'byte_length',m.byte_length,'sha256',m.sha256,
    'image_base64',replace(encode(m.image_bytes,'base64'),chr(10),'')) INTO result
  FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
  JOIN private.saker_publication_assets m USING(owner_id,operation_id)
  WHERE o.post_id=p_post AND m.asset_id=p_asset AND o.state='published' AND o.current_edit_operation_id IS NULL AND o.content_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
    AND m.image_bytes IS NOT NULL
    AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
    AND private.saker_publication_visible(p_owner,o.owner_id,o.audience);
  IF result IS NULL THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION private.saker_publication_engagement_available(p_viewer uuid,p_post uuid,p_comment uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM private.saker_publication_operations o WHERE o.post_id=p_post AND o.state='published' AND o.current_edit_operation_id IS NULL AND o.content_revision=1 AND o.consent_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND private.saker_publication_visible(p_viewer,o.owner_id,o.audience))
 AND (p_comment IS NULL OR EXISTS(SELECT 1 FROM private.saker_publication_comments c WHERE c.post_id=p_post AND c.comment_id=p_comment AND c.deleted_at IS NULL AND private.saker_publication_comment_view(p_viewer,p_post,p_comment) IS NOT NULL));
$$;

CREATE OR REPLACE FUNCTION public.saker_publication_comment_create(p_owner uuid,p_session uuid,p_post uuid,p_request uuid,p_body text,p_parent uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;prior private.saker_publication_comments;digest text;parent_author uuid;new_comment uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_body IS NULL OR char_length(p_body) NOT BETWEEN 1 AND 2000 OR octet_length(p_body)>8000 OR btrim(p_body,E' \t\r\n')='' OR translate(p_body,E'\t\n\r','') ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid publication comment' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',1,'kind','comment_create','post_id',p_post,'parent_comment_id',p_parent,'body',p_body)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_comments WHERE author_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.post_id<>p_post OR prior.request_sha256<>digest THEN RAISE EXCEPTION 'Comment request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_comment_receipt(p_owner,p_request);
 END IF;
 -- Serialize bounded author admission before publication (same order as prepare).
 INSERT INTO private.saker_publication_actors(owner_id) VALUES(p_owner) ON CONFLICT(owner_id) DO NOTHING;
 PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 -- Recipient FK locks precede publication locks, including account-deletion cascades.
 PERFORM 1 FROM auth.users WHERE id IN(
  SELECT owner_id FROM private.saker_publication_operations WHERE post_id=p_post
  UNION SELECT author_id FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_parent
 ) ORDER BY id FOR SHARE;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 SELECT * INTO prior FROM private.saker_publication_comments WHERE author_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.post_id<>p_post OR prior.request_sha256<>digest THEN RAISE EXCEPTION 'Comment request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_comment_receipt(p_owner,p_request);
 END IF;
 IF publication.post_id IS NULL OR publication.current_edit_operation_id IS NOT NULL OR publication.content_revision<>1 OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR publication.moderation_state<>'visible' OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 -- Retained tombstones count too; exact receipts above always remain recoverable.
 IF (SELECT count(*) FROM private.saker_publication_comments WHERE author_id=p_owner)>=16384 OR (SELECT count(*) FROM private.saker_publication_comments WHERE post_id=p_post)>=4096 THEN RAISE EXCEPTION 'Comment quota exceeded' USING ERRCODE='54000';END IF;
 IF p_parent IS NOT NULL THEN
  SELECT author_id INTO parent_author FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_parent AND deleted_at IS NULL AND moderation_state='visible' AND requested_parent_id IS NULL;
  IF NOT FOUND OR NOT private.saker_publication_visible(p_owner,parent_author,'public') THEN RAISE EXCEPTION 'Parent comment unavailable' USING ERRCODE='P0002';END IF;
 END IF;
 INSERT INTO private.saker_publication_comments(post_id,author_id,request_id,request_sha256,parent_comment_id,requested_parent_id,body) VALUES(p_post,p_owner,p_request,digest,p_parent,p_parent,p_body) RETURNING comment_id INTO new_comment;
 IF publication.owner_id<>p_owner THEN
  INSERT INTO private.saker_publication_notifications(recipient_id,author_id,post_id,comment_id,source_comment_id,kind) VALUES(publication.owner_id,p_owner,p_post,new_comment,new_comment,'comment');
 END IF;
 IF p_parent IS NOT NULL AND parent_author<>p_owner AND parent_author<>publication.owner_id THEN
  INSERT INTO private.saker_publication_notifications(recipient_id,author_id,post_id,comment_id,source_comment_id,kind) VALUES(parent_author,p_owner,p_post,new_comment,new_comment,'reply');
 END IF;
 RETURN private.saker_publication_comment_receipt(p_owner,p_request);
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_comment_read(p_owner uuid,p_session uuid,p_post uuid,p_comment uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_comment IS NULL THEN RAISE EXCEPTION 'Invalid comment request' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR publication.current_edit_operation_id IS NOT NULL OR publication.content_revision<>1 OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR publication.moderation_state<>'visible' OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 result:=private.saker_publication_comment_view(p_owner,p_post,p_comment);
 IF result IS NULL THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_comments(p_owner uuid,p_session uuid,p_post uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;boundary_time timestamptz;boundary_id uuid;rows jsonb;items jsonb;result jsonb;next_id uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Invalid comment page' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR publication.current_edit_operation_id IS NOT NULL OR publication.content_revision<>1 OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR publication.moderation_state<>'visible' OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 IF p_before IS NOT NULL THEN
  SELECT c.created_at,c.comment_id INTO boundary_time,boundary_id FROM private.saker_publication_comments c WHERE c.post_id=p_post AND c.comment_id=p_before AND private.saker_publication_comment_view(p_owner,p_post,c.comment_id) IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment cursor unavailable; refresh required' USING ERRCODE='22023';END IF;
 END IF;
 SELECT COALESCE(jsonb_agg(item ORDER BY created_at DESC,comment_id DESC),'[]'::jsonb) INTO rows FROM (
  SELECT c.created_at,c.comment_id,private.saker_publication_comment_view(p_owner,p_post,c.comment_id) AS item
  FROM private.saker_publication_comments c WHERE c.post_id=p_post AND c.moderation_state='visible' AND private.saker_publication_comment_view(p_owner,p_post,c.comment_id) IS NOT NULL
  AND(p_before IS NULL OR(c.created_at,c.comment_id)<(boundary_time,boundary_id)) ORDER BY c.created_at DESC,c.comment_id DESC LIMIT p_limit+1
 )page;
 SELECT COALESCE(jsonb_agg(value ORDER BY ordinal),'[]'::jsonb) INTO items FROM jsonb_array_elements(rows) WITH ORDINALITY AS entry(value,ordinal) WHERE ordinal<=p_limit;
 IF jsonb_array_length(rows)>p_limit THEN next_id:=(items->(p_limit-1)->>'comment_id')::uuid;END IF;
 result:=jsonb_build_object('comment_read_version',1,'post_id',p_post,'items',items,'next_before',next_id);
 IF octet_length(result::text)>524288 THEN RAISE EXCEPTION 'Comment page too large' USING ERRCODE='54000';END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_comment_root(p_owner uuid,p_session uuid,p_post uuid,p_comment uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;source private.saker_publication_comments;root jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_comment IS NULL THEN RAISE EXCEPTION 'Invalid comment root request' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR publication.current_edit_operation_id IS NOT NULL OR publication.content_revision<>1 OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR publication.moderation_state<>'visible' OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO source FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment;
 IF NOT FOUND OR private.saker_publication_comment_view(p_owner,p_post,p_comment) IS NULL THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
 IF source.requested_parent_id IS NULL THEN root:=private.saker_publication_comment_view(p_owner,p_post,p_comment);
 ELSE root:=private.saker_publication_comment_view(p_owner,p_post,source.requested_parent_id);END IF;
 -- A physically erased root cannot turn a surviving reply into a new root.
 -- Return no original erased UUID/actor/body; root tombstones may be displayed
 -- while present, with reply admission still independently checked by create.
 RETURN jsonb_build_object('comment_root_version',1,'post_id',p_post,'comment_id',p_comment,'state',CASE WHEN root IS NULL THEN 'unavailable' ELSE 'available' END,'root',root);
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_report(p_owner uuid,p_session uuid,p_post uuid,p_request uuid,p_reason text,p_note text DEFAULT NULL,p_comment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE prior private.saker_publication_report_requests;existing private.saker_publication_report_cases;
 publication private.saker_publication_operations;target private.saker_publication_comments;
 digest text;target_owner uuid;publication_owner uuid;visible jsonb;evidence jsonb;report uuid;made boolean:=false;status_snapshot text;instant timestamptz;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_reason IS NULL OR p_reason NOT IN ('spam','harassment','hate','nudity','violence','self_harm','misinformation','impersonation','other') OR(p_note IS NOT NULL AND(char_length(p_note) NOT BETWEEN 1 AND 1000 OR octet_length(p_note)>4000 OR p_note<>btrim(p_note,E' \t\r\n') OR translate(p_note,E'\t\n\r','') ~ '[[:cntrl:]]' OR p_note ~ U&'[\007F-\009F\202A-\202E\2066-\2069]')) THEN RAISE EXCEPTION 'Invalid publication report' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',1,'kind','report','post_id',p_post,'comment_id',p_comment,'reason',p_reason,'note',p_note)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Report request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_report_receipt(p_owner,p_request);
 END IF;
 -- No actor allocation and no Auth UPDATE lock: reciprocal reports must not
 -- upgrade locks on each other's accounts. Hash collision only serializes work.
 PERFORM pg_advisory_xact_lock(hashtextextended('saker-publication-report:'||p_owner::text,0));
 SELECT * INTO prior FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Report request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_report_receipt(p_owner,p_request);
 END IF;
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF(SELECT count(*) FROM private.saker_publication_report_requests WHERE owner_id=p_owner)>=32768 THEN RAISE EXCEPTION 'Report request quota exceeded' USING ERRCODE='54000';END IF;
 SELECT * INTO existing FROM private.saker_publication_report_cases WHERE reporter_id=p_owner AND post_id=p_post AND comment_id IS NOT DISTINCT FROM p_comment AND status IN ('open','under_review');
 IF FOUND THEN target_owner:=existing.target_owner_id;publication_owner:=existing.publication_owner_id;
 ELSE
  SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post;
  IF NOT FOUND THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
  publication_owner:=publication.owner_id;
  IF p_comment IS NULL THEN target_owner:=publication_owner;
  ELSE
   SELECT * INTO target FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment;
   IF NOT FOUND THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
   target_owner:=target.author_id;
  END IF;
 END IF;
 PERFORM 1 FROM auth.users WHERE id IN(p_owner,target_owner,publication_owner) ORDER BY id FOR SHARE;
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 -- Lock publication/comment before case rows even for an old duplicate.
 -- Current visibility is not required for that existing private relationship.
 -- UPDATE serializes the retained per-post case bound across reporters.
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 IF p_comment IS NOT NULL THEN PERFORM 1 FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment FOR SHARE;END IF;
 -- Existing own open cases allow a duplicate acknowledgment after revocation,
 -- without recopying evidence, changing the note or revealing new target data.
 SELECT * INTO existing FROM private.saker_publication_report_cases WHERE reporter_id=p_owner AND post_id=p_post AND comment_id IS NOT DISTINCT FROM p_comment AND status IN ('open','under_review') FOR UPDATE;
 IF FOUND THEN
  IF existing.target_owner_id<>target_owner OR existing.publication_owner_id<>publication_owner THEN RAISE EXCEPTION 'Report target conflict' USING ERRCODE='23505';END IF;
  report:=existing.report_id;status_snapshot:=existing.status;
 ELSE
  SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
  IF NOT FOUND OR publication.owner_id<>publication_owner OR publication.current_edit_operation_id IS NOT NULL OR publication.content_revision<>1 OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR publication.moderation_state<>'visible' OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
  IF p_comment IS NULL THEN
   IF target_owner<>publication.owner_id THEN RAISE EXCEPTION 'Report target conflict' USING ERRCODE='23505';END IF;
   visible:=private.saker_publication_view(publication.owner_id,publication.operation_id);
   evidence:=jsonb_build_object('evidence_version',1,'kind','post','post_id',p_post,'actor_id',visible->'actor_id','publication_revision',visible->'publication_revision','projection_kind',visible#>>'{projection,kind}','caption_excerpt',left(COALESCE(visible->>'caption',''),280),'media',visible->'media');
  ELSE
   SELECT * INTO target FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment FOR SHARE;
   IF NOT FOUND OR target.author_id<>target_owner OR target.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
   visible:=private.saker_publication_comment_view(p_owner,p_post,p_comment);
   evidence:=jsonb_build_object('evidence_version',1,'kind','comment','post_id',p_post,'comment_id',p_comment,'actor_id',visible->'actor_id','parent_comment_id',visible->'parent_comment_id','comment_read_version',visible->'comment_read_version','comment_state',visible->'state','body_excerpt',left(COALESCE(visible->>'body',''),280));
  END IF;
  IF visible IS NULL THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
  IF target_owner=p_owner THEN RAISE EXCEPTION 'Cannot report own publication content' USING ERRCODE='42501';END IF;
  evidence:=evidence||jsonb_build_object('visible_sha256',encode(extensions.digest(convert_to(visible::text,'UTF8'),'sha256'),'hex'));
  instant:=clock_timestamp();
  -- Count retained new-report receipts, including purged evidence, not aliases.
  IF(SELECT count(*) FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND created AND submitted_at>=instant-interval '1 day')>=20 OR(SELECT count(*) FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND created AND submitted_at>=instant-interval '10 minutes')>=5 THEN RAISE EXCEPTION 'Report rate limit exceeded' USING ERRCODE='54000';END IF;
  IF(SELECT count(*) FROM private.saker_publication_report_cases WHERE reporter_id=p_owner)>=4096 OR(SELECT count(*) FROM private.saker_publication_report_cases WHERE post_id=p_post)>=8192 THEN RAISE EXCEPTION 'Report case quota exceeded' USING ERRCODE='54000';END IF;
  INSERT INTO private.saker_publication_report_cases(reporter_id,target_owner_id,publication_owner_id,post_id,comment_id,reason,reporter_note,evidence)VALUES(p_owner,target_owner,publication_owner,p_post,p_comment,p_reason,p_note,evidence)RETURNING report_id INTO report;
  made:=true;status_snapshot:='open';
 END IF;
 INSERT INTO private.saker_publication_report_requests(owner_id,request_id,request_sha256,report_id,post_id,comment_id,status_snapshot,created)VALUES(p_owner,p_request,digest,report,p_post,p_comment,status_snapshot,made);
 RETURN private.saker_publication_report_receipt(p_owner,p_request);
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_withdraw(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE prior private.saker_publication_operations;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid publication withdrawal' USING ERRCODE='22023'; END IF;
  SELECT * INTO prior FROM private.saker_publication_operations
    WHERE owner_id=p_owner AND post_id=p_post FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  IF prior.state<>'published' OR prior.consent_revision<>1 THEN
    RAISE EXCEPTION 'Publication is not published' USING ERRCODE='23505';
  END IF;
  UPDATE private.saker_publication_operations
    SET withdrawn_at=date_trunc('milliseconds',clock_timestamp()),withdrawal_id=gen_random_uuid(),withdrawal_revision=content_revision::bigint+1
    WHERE owner_id=p_owner AND post_id=p_post AND withdrawn_at IS NULL;
  RETURN private.saker_publication_withdrawal_receipt(p_owner,p_post);
END $$;

CREATE FUNCTION private.saker_publication_current_media(p_author uuid,p_operation uuid)
RETURNS TABLE(asset_id uuid,slot integer,width integer,height integer,byte_length integer,sha256 text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT m.asset_id,m.slot,m.width,m.height,m.byte_length,m.sha256
 FROM private.saker_publication_current(p_author,p_operation) h JOIN private.saker_publication_assets m
 ON m.owner_id=p_author AND m.operation_id=p_operation WHERE h.edit_operation_id IS NULL AND m.image_bytes IS NOT NULL
 UNION ALL
 SELECT m.asset_id,m.slot,m.width,m.height,m.byte_length,m.sha256
 FROM private.saker_publication_current(p_author,p_operation) h JOIN private.saker_publication_edit_assets m
 ON m.owner_id=p_author AND m.operation_id=h.edit_operation_id WHERE h.edit_operation_id IS NOT NULL AND m.image_bytes IS NOT NULL;
$$;
CREATE FUNCTION private.saker_publication_view_v2(p_author uuid,p_operation uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('publication_read_version',2,'actor_id',a.actor_id,'post_id',o.post_id,'publication_revision',h.content_revision,
 'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'updated_at',to_char(h.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'audience',h.audience,'caption',h.review_json::jsonb->'caption','projection',h.review_json::jsonb->'projection',
 'media',COALESCE((SELECT jsonb_agg(jsonb_build_object('asset_id',m.asset_id,'slot',m.slot,'mime_type','image/png','width',m.width,'height',m.height,'byte_length',m.byte_length,'sha256',m.sha256)ORDER BY m.slot)
 FROM private.saker_publication_current_media(o.owner_id,o.operation_id)m),'[]'::jsonb))
 FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
 CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h
 WHERE o.owner_id=p_author AND o.operation_id=p_operation;
$$;
CREATE FUNCTION public.saker_publication_edit_head(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE original private.saker_publication_operations;result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 SELECT * INTO original FROM private.saker_publication_operations WHERE owner_id=p_owner AND post_id=p_post FOR SHARE;
 IF NOT FOUND OR original.state IS DISTINCT FROM 'published' THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 SELECT jsonb_build_object('publication_head_version',1,'post_id',o.post_id,'actor_id',a.actor_id,'publication_revision',o.content_revision,
 'withdrawal_revision',o.withdrawal_revision,'state',CASE WHEN o.withdrawn_at IS NOT NULL THEN 'withdrawn' WHEN o.moderation_state<>'visible' THEN 'hidden' ELSE 'published' END,
 'publication',private.saker_publication_view_v2(o.owner_id,o.operation_id)) INTO result
 FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id) WHERE o.owner_id=p_owner AND o.post_id=p_post;
 RETURN result;
END $$;
CREATE FUNCTION public.saker_publication_read_v2(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid publication request' USING ERRCODE='22023';END IF;
 SELECT private.saker_publication_view_v2(o.owner_id,o.operation_id) INTO result
 FROM private.saker_publication_operations o CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h
 WHERE o.post_id=p_post AND private.saker_publication_visible(p_owner,o.owner_id,h.audience);
 IF result IS NULL THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;RETURN result;
END $$;
CREATE FUNCTION public.saker_publication_asset_read_v2(p_owner uuid,p_session uuid,p_post uuid,p_revision integer,p_asset uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_asset IS NULL OR p_revision IS NULL OR p_revision<1 THEN RAISE EXCEPTION 'Invalid publication request' USING ERRCODE='22023';END IF;
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 SELECT jsonb_build_object('publication_read_version',2,'actor_id',a.actor_id,'post_id',o.post_id,'publication_revision',h.content_revision,
 'asset_id',m.asset_id,'slot',m.slot,'mime_type','image/png','width',m.width,'height',m.height,'byte_length',m.byte_length,'sha256',m.sha256,
 'image_base64',replace(encode(m.image_bytes,'base64'),chr(10),'')) INTO result
 FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
 CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h
 CROSS JOIN LATERAL (
 SELECT asset_id,slot,width,height,byte_length,sha256,image_bytes FROM private.saker_publication_assets original_asset
 WHERE h.edit_operation_id IS NULL AND original_asset.owner_id=o.owner_id AND original_asset.operation_id=o.operation_id AND original_asset.asset_id=p_asset AND original_asset.image_bytes IS NOT NULL
 UNION ALL
 SELECT asset_id,slot,width,height,byte_length,sha256,image_bytes FROM private.saker_publication_edit_assets edit_asset
 WHERE h.edit_operation_id IS NOT NULL AND edit_asset.owner_id=o.owner_id AND edit_asset.operation_id=h.edit_operation_id AND edit_asset.asset_id=p_asset AND edit_asset.image_bytes IS NOT NULL
 )m
 WHERE o.post_id=p_post AND h.content_revision=p_revision AND m.asset_id=p_asset AND private.saker_publication_visible(p_owner,o.owner_id,h.audience);
 IF result IS NULL THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;RETURN result;
END $$;

CREATE FUNCTION public.saker_profile_publications_v2(p_owner uuid,p_session uuid,p_profile uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb; boundary_time timestamptz; boundary_id uuid; candidate_count integer; admitted_count integer;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_profile IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid publication request' USING ERRCODE='22023';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT o.published_at,o.post_id INTO boundary_time,boundary_id
    FROM private.saker_publication_operations o CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h
    WHERE o.owner_id=p_profile AND o.post_id=p_before AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible'
      AND o.consent_revision=1 AND h.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
      AND private.saker_publication_visible(p_owner,o.owner_id,h.audience);
    IF NOT FOUND THEN
      RETURN jsonb_build_object('publication_read_version',2,'profile_user_id',p_profile,'items','[]'::jsonb,'next_before',NULL);
    END IF;
  END IF;
  -- Full approved projections have a byte budget as well as a row budget. A
  -- short page can retain a cursor; clients must not infer completion by count.
  WITH candidates AS MATERIALIZED (
    SELECT o.published_at,o.post_id,private.saker_publication_view_v2(o.owner_id,o.operation_id) AS item
    FROM private.saker_publication_operations o CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h
    WHERE o.owner_id=p_profile AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
      AND h.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
      AND private.saker_publication_visible(p_owner,o.owner_id,h.audience)
      AND (p_before IS NULL OR (o.published_at,o.post_id)<(boundary_time,boundary_id))
    ORDER BY o.published_at DESC,o.post_id DESC LIMIT p_limit
  ), budgeted AS (
    SELECT *,sum(octet_length(item::text)) OVER (ORDER BY published_at DESC,post_id DESC) AS bytes
    FROM candidates
  ), admitted AS (
    SELECT * FROM budgeted WHERE bytes<=524288
  )
  SELECT jsonb_build_object('publication_read_version',2,'profile_user_id',p_profile,
    'items',COALESCE((SELECT jsonb_agg(item ORDER BY published_at DESC,post_id DESC) FROM admitted),'[]'::jsonb),
    'next_before',CASE WHEN (SELECT count(*) FROM candidates)=p_limit
        OR EXISTS (SELECT 1 FROM budgeted WHERE bytes>524288)
      THEN (SELECT post_id FROM admitted ORDER BY published_at,post_id LIMIT 1) ELSE NULL END)
    ,(SELECT count(*) FROM candidates),(SELECT count(*) FROM admitted)
  INTO result,candidate_count,admitted_count;
  IF candidate_count>0 AND admitted_count=0 THEN
    -- Compact valid JSON can expand when jsonb renders extreme numeric exponents.
    -- No visible first item may silently turn into a completed empty page.
    RAISE EXCEPTION 'Publication projection exceeds recipient budget' USING ERRCODE='54000';
  END IF;
  RETURN result;
END $$;

CREATE FUNCTION public.saker_routine_templates_v2(p_owner uuid,p_session uuid,p_actor uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb; boundary_time timestamptz; boundary_id uuid;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_actor IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid template request' USING ERRCODE='22023';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT o.published_at,o.post_id INTO boundary_time,boundary_id
    FROM private.saker_publication_operations o CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h JOIN private.saker_publication_actors a USING(owner_id)
    WHERE a.actor_id=p_actor AND o.post_id=p_before AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible'
      AND o.consent_revision=1 AND h.review_json::jsonb->'projection'->>'kind'='routine_template'
      AND private.saker_routine_template_visible(p_owner,o.owner_id,h.audience);
    IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  END IF;
  SELECT COALESCE(jsonb_agg(item ORDER BY published_at DESC,post_id DESC),'[]'::jsonb) INTO result
  FROM (
    SELECT o.published_at,o.post_id,jsonb_strip_nulls(jsonb_build_object(
      'template_read_version',2,'actor_id',a.actor_id,'post_id',o.post_id,
      'publication_revision',h.content_revision,'updated_at',to_char(h.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'audience',h.audience,'title',h.review_json::jsonb->'projection'->'title',
      'exercise_count',jsonb_array_length(h.review_json::jsonb->'projection'->'exercises'))) AS item
    FROM private.saker_publication_operations o CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h JOIN private.saker_publication_actors a USING(owner_id)
    WHERE a.actor_id=p_actor AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
      AND h.review_json::jsonb->'projection'->>'kind'='routine_template'
      AND private.saker_routine_template_visible(p_owner,o.owner_id,h.audience)
      AND (p_before IS NULL OR (o.published_at,o.post_id)<(boundary_time,boundary_id))
    ORDER BY o.published_at DESC,o.post_id DESC LIMIT p_limit
  ) page;
  RETURN result;
END $$;

CREATE FUNCTION public.saker_routine_template_v2(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid template request' USING ERRCODE='22023'; END IF;
  SELECT jsonb_build_object('template_read_version',2,'actor_id',a.actor_id,'post_id',o.post_id,
    'publication_revision',h.content_revision,'updated_at',to_char(h.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'audience',h.audience,'projection',h.review_json::jsonb->'projection') INTO result
  FROM private.saker_publication_operations o CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h JOIN private.saker_publication_actors a USING(owner_id)
  WHERE o.post_id=p_post AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
    AND h.review_json::jsonb->'projection'->>'kind'='routine_template'
    AND private.saker_routine_template_visible(p_owner,o.owner_id,h.audience);
  IF NOT FOUND THEN RAISE EXCEPTION 'Template unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

CREATE FUNCTION public.saker_routine_template_actor_v2(p_owner uuid,p_session uuid,p_profile uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_profile IS NULL THEN
    RAISE EXCEPTION 'Invalid template profile' USING ERRCODE='22023';
  END IF;
  SELECT a.actor_id INTO actor
  FROM private.saker_publication_actors a
  WHERE a.owner_id=p_profile
    AND EXISTS (SELECT 1 FROM public.user_profiles WHERE id=p_profile)
    AND EXISTS (SELECT 1 FROM private.saker_publication_operations o CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h
      WHERE o.owner_id=a.owner_id AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
        AND h.review_json::jsonb->'projection'->>'kind'='routine_template'
        AND private.saker_routine_template_visible(p_owner,o.owner_id,h.audience));
  RETURN jsonb_build_object('actor_lookup_version',2,'profile_user_id',p_profile,'actor_id',actor);
END $$;

CREATE FUNCTION private.saker_publication_engagement_available_v2(p_viewer uuid,p_post uuid,p_comment uuid,p_revision integer DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM private.saker_publication_operations o
 CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h
 WHERE o.post_id=p_post AND(p_revision IS NULL OR h.content_revision=p_revision) AND private.saker_publication_visible(p_viewer,o.owner_id,h.audience))
 AND(p_comment IS NULL OR EXISTS(SELECT 1 FROM private.saker_publication_comments c WHERE c.post_id=p_post AND c.comment_id=p_comment AND c.deleted_at IS NULL AND private.saker_publication_comment_view(p_viewer,p_post,p_comment) IS NOT NULL));
$$;
CREATE FUNCTION private.saker_publication_comment_view_v2(p_viewer uuid,p_post uuid,p_comment uuid,p_revision integer)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT private.saker_publication_comment_view(p_viewer,p_post,p_comment)||jsonb_build_object('comment_read_version',2,'publication_revision',p_revision)
 WHERE p_revision IS NOT NULL AND p_revision>=1 AND private.saker_publication_engagement_available_v2(p_viewer,p_post,NULL,p_revision);
$$;

CREATE FUNCTION public.saker_publication_comment_read_v2(p_owner uuid,p_session uuid,p_post uuid,p_revision integer,p_comment uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_revision IS NULL OR p_revision<1 OR p_post IS NULL OR p_comment IS NULL THEN RAISE EXCEPTION 'Invalid comment request' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR NOT private.saker_publication_engagement_available_v2(p_owner,p_post,NULL,p_revision) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 result:=private.saker_publication_comment_view_v2(p_owner,p_post,p_comment,p_revision);
 IF result IS NULL THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
 RETURN result;
END $$;

CREATE FUNCTION public.saker_publication_comments_v2(p_owner uuid,p_session uuid,p_post uuid,p_revision integer,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;boundary_time timestamptz;boundary_id uuid;rows jsonb;items jsonb;result jsonb;next_id uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_revision IS NULL OR p_revision<1 OR p_post IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Invalid comment page' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR NOT private.saker_publication_engagement_available_v2(p_owner,p_post,NULL,p_revision) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 IF p_before IS NOT NULL THEN
  SELECT c.created_at,c.comment_id INTO boundary_time,boundary_id FROM private.saker_publication_comments c WHERE c.post_id=p_post AND c.comment_id=p_before AND private.saker_publication_comment_view_v2(p_owner,p_post,c.comment_id,p_revision) IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment cursor unavailable; refresh required' USING ERRCODE='22023';END IF;
 END IF;
 SELECT COALESCE(jsonb_agg(item ORDER BY created_at DESC,comment_id DESC),'[]'::jsonb) INTO rows FROM (
  SELECT c.created_at,c.comment_id,private.saker_publication_comment_view_v2(p_owner,p_post,c.comment_id,p_revision) AS item
  FROM private.saker_publication_comments c WHERE c.post_id=p_post AND c.moderation_state='visible' AND private.saker_publication_comment_view_v2(p_owner,p_post,c.comment_id,p_revision) IS NOT NULL
  AND(p_before IS NULL OR(c.created_at,c.comment_id)<(boundary_time,boundary_id)) ORDER BY c.created_at DESC,c.comment_id DESC LIMIT p_limit+1
 )page;
 SELECT COALESCE(jsonb_agg(value ORDER BY ordinal),'[]'::jsonb) INTO items FROM jsonb_array_elements(rows) WITH ORDINALITY AS entry(value,ordinal) WHERE ordinal<=p_limit;
 IF jsonb_array_length(rows)>p_limit THEN next_id:=(items->(p_limit-1)->>'comment_id')::uuid;END IF;
 result:=jsonb_build_object('comment_read_version',2,'publication_revision',p_revision,'post_id',p_post,'items',items,'next_before',next_id);
 IF octet_length(result::text)>524288 THEN RAISE EXCEPTION 'Comment page too large' USING ERRCODE='54000';END IF;
 RETURN result;
END $$;

CREATE FUNCTION public.saker_publication_comment_root_v2(p_owner uuid,p_session uuid,p_post uuid,p_revision integer,p_comment uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;source private.saker_publication_comments;root jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_revision IS NULL OR p_revision<1 OR p_post IS NULL OR p_comment IS NULL THEN RAISE EXCEPTION 'Invalid comment root request' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR NOT private.saker_publication_engagement_available_v2(p_owner,p_post,NULL,p_revision) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO source FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment;
 IF NOT FOUND OR private.saker_publication_comment_view_v2(p_owner,p_post,p_comment,p_revision) IS NULL THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
 IF source.requested_parent_id IS NULL THEN root:=private.saker_publication_comment_view_v2(p_owner,p_post,p_comment,p_revision);
 ELSE root:=private.saker_publication_comment_view_v2(p_owner,p_post,source.requested_parent_id,p_revision);END IF;
 -- A physically erased root cannot turn a surviving reply into a new root.
 -- Return no original erased UUID/actor/body; root tombstones may be displayed
 -- while present, with reply admission still independently checked by create.
 RETURN jsonb_build_object('comment_root_version',2,'publication_revision',p_revision,'post_id',p_post,'comment_id',p_comment,'state',CASE WHEN root IS NULL THEN 'unavailable' ELSE 'available' END,'root',root);
END $$;

CREATE FUNCTION public.saker_publication_engagement_v2(p_owner uuid,p_session uuid,p_post uuid,p_revision integer,p_comment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE total bigint;own_reaction uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_revision IS NULL OR p_revision<1 OR p_post IS NULL THEN RAISE EXCEPTION 'Invalid engagement target' USING ERRCODE='22023';END IF;
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT private.saker_publication_engagement_available_v2(p_owner,p_post,p_comment,p_revision) THEN RAISE EXCEPTION 'Publication target unavailable' USING ERRCODE='P0002';END IF;
 SELECT count(*),max(CASE WHEN r.owner_id=p_owner THEN r.reaction_id::text END)::uuid INTO total,own_reaction
 FROM private.saker_publication_reactions r
 JOIN private.saker_publication_operations o ON o.post_id=r.post_id AND o.owner_id=r.disclosure_owner_id
 WHERE r.post_id=p_post AND r.comment_id IS NOT DISTINCT FROM p_comment
 AND r.undone_at IS NULL AND private.saker_publication_visible(p_owner,r.owner_id,'public')
 AND (r.owner_id=p_owner OR private.saker_publication_reaction_audience_visible(p_owner,r.reaction_id));
 RETURN jsonb_build_object('engagement_version',2,'publication_revision',p_revision,'post_id',p_post,'comment_id',p_comment,'like_count',total,'liked_by_me',own_reaction IS NOT NULL,'my_reaction_id',own_reaction);
END $$;

CREATE FUNCTION private.saker_publication_notification_view_v2(p_owner uuid,p_notification uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('publication_notification_version',2,'notification_id',n.notification_id,'kind',n.kind,'actor_id',a.actor_id,'post_id',n.post_id,'comment_id',n.comment_id,'created_at',to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'read_at',CASE WHEN n.read_at IS NOT NULL THEN to_char(n.read_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)
 FROM private.saker_publication_notifications n JOIN private.saker_publication_actors a ON a.owner_id=n.author_id
 WHERE n.recipient_id=p_owner AND n.notification_id=p_notification AND private.saker_publication_visible(p_owner,n.author_id,'public') AND private.saker_publication_engagement_available_v2(p_owner,n.post_id,n.comment_id,NULL)
 AND ((n.reaction_id IS NOT NULL AND EXISTS(SELECT 1 FROM private.saker_publication_reactions r WHERE r.reaction_id=n.reaction_id AND r.owner_id=n.author_id AND r.post_id=n.post_id AND r.comment_id IS NOT DISTINCT FROM n.comment_id AND r.undone_at IS NULL AND private.saker_publication_reaction_audience_visible(p_owner,r.reaction_id))) OR
      (n.source_comment_id IS NOT NULL AND EXISTS(SELECT 1 FROM private.saker_publication_comments c WHERE c.comment_id=n.source_comment_id AND c.post_id=n.post_id AND c.author_id=n.author_id AND c.deleted_at IS NULL)));
$$;

CREATE FUNCTION public.saker_publication_notifications_v2(p_owner uuid,p_session uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE boundary_time timestamptz;boundary_id uuid;rows jsonb;items jsonb;next_id uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Invalid notification page' USING ERRCODE='22023';END IF;
 IF p_before IS NOT NULL THEN
  SELECT n.created_at,n.notification_id INTO boundary_time,boundary_id FROM private.saker_publication_notifications n WHERE n.recipient_id=p_owner AND n.notification_id=p_before AND private.saker_publication_notification_view_v2(p_owner,n.notification_id) IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Notification cursor unavailable; refresh required' USING ERRCODE='22023';END IF;
 END IF;
 SELECT COALESCE(jsonb_agg(item ORDER BY created_at DESC,notification_id DESC),'[]'::jsonb) INTO rows FROM (
  SELECT n.created_at,n.notification_id,private.saker_publication_notification_view_v2(p_owner,n.notification_id) AS item FROM private.saker_publication_notifications n
  WHERE n.recipient_id=p_owner AND private.saker_publication_notification_view_v2(p_owner,n.notification_id) IS NOT NULL AND(p_before IS NULL OR(n.created_at,n.notification_id)<(boundary_time,boundary_id)) ORDER BY n.created_at DESC,n.notification_id DESC LIMIT p_limit+1
 )page;
 SELECT COALESCE(jsonb_agg(value ORDER BY ordinal),'[]'::jsonb) INTO items FROM jsonb_array_elements(rows) WITH ORDINALITY AS entry(value,ordinal) WHERE ordinal<=p_limit;
 IF jsonb_array_length(rows)>p_limit THEN next_id:=(items->(p_limit-1)->>'notification_id')::uuid;END IF;
 RETURN jsonb_build_object('publication_notification_version',2,'items',items,'next_before',next_id);
END $$;

CREATE FUNCTION public.saker_publication_notification_count_v2(p_owner uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE total bigint;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 SELECT count(*) INTO total FROM private.saker_publication_notifications n WHERE n.recipient_id=p_owner AND n.read_at IS NULL AND private.saker_publication_notification_view_v2(p_owner,n.notification_id) IS NOT NULL;
 RETURN jsonb_build_object('publication_notification_version',2,'unread_count',total);
END $$;

CREATE FUNCTION public.saker_publication_notification_read_v2(p_owner uuid,p_session uuid,p_notification uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 PERFORM 1 FROM private.saker_publication_notifications WHERE recipient_id=p_owner AND notification_id=p_notification FOR UPDATE;
 result:=private.saker_publication_notification_view_v2(p_owner,p_notification);
 IF result IS NULL THEN RAISE EXCEPTION 'Notification unavailable' USING ERRCODE='P0002';END IF;
 UPDATE private.saker_publication_notifications SET read_at=GREATEST(created_at,date_trunc('milliseconds',clock_timestamp())) WHERE recipient_id=p_owner AND notification_id=p_notification AND read_at IS NULL;
 RETURN private.saker_publication_notification_view_v2(p_owner,p_notification);
END $$;


ALTER TABLE private.saker_publication_comments ADD COLUMN admitted_revision integer NOT NULL DEFAULT 1 CHECK(admitted_revision BETWEEN 1 AND 2147483647);
ALTER TABLE private.saker_publication_reactions ADD COLUMN admitted_revision integer NOT NULL DEFAULT 1 CHECK(admitted_revision BETWEEN 1 AND 2147483647);

CREATE OR REPLACE FUNCTION private.saker_publication_stamp_comment_audience()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE head_revision integer;audience text;parent_audience text;
BEGIN
 IF TG_OP IS DISTINCT FROM 'INSERT' OR TG_TABLE_SCHEMA IS DISTINCT FROM 'private' OR TG_TABLE_NAME IS DISTINCT FROM 'saker_publication_comments' THEN RAISE EXCEPTION 'Comment trigger target required' USING ERRCODE='42501';END IF;
 SELECT h.audience,h.content_revision INTO audience,head_revision FROM private.saker_publication_operations o CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h
 WHERE o.post_id=NEW.post_id AND o.state='published' AND o.consent_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible';
 IF NOT FOUND OR NEW.requested_parent_id IS DISTINCT FROM NEW.parent_comment_id THEN
  RAISE EXCEPTION 'Publication target unavailable' USING ERRCODE='P0002';END IF;
 IF NEW.parent_comment_id IS NOT NULL THEN
  SELECT p.disclosure_audience INTO parent_audience FROM private.saker_publication_comments p
  WHERE p.post_id=NEW.post_id AND p.comment_id=NEW.parent_comment_id AND p.deleted_at IS NULL
   AND private.saker_publication_comment_view(NEW.author_id,p.post_id,p.comment_id) IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Parent comment unavailable' USING ERRCODE='P0002';END IF;
  audience:=private.saker_publication_narrow_audience(audience,parent_audience);
 END IF;
 NEW.admitted_revision:=head_revision;NEW.disclosure_audience:=audience;RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION private.saker_publication_stamp_reaction_audience()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE head_revision integer;audience text;post_owner uuid;comment_audience text;
BEGIN
 IF TG_OP IS DISTINCT FROM 'INSERT' OR TG_TABLE_SCHEMA IS DISTINCT FROM 'private' OR TG_TABLE_NAME IS DISTINCT FROM 'saker_publication_reactions' THEN RAISE EXCEPTION 'Reaction trigger target required' USING ERRCODE='42501';END IF;
 SELECT h.audience,o.owner_id,h.content_revision INTO audience,post_owner,head_revision FROM private.saker_publication_operations o CROSS JOIN LATERAL private.saker_publication_current(o.owner_id,o.operation_id)h
 WHERE o.post_id=NEW.post_id AND o.state='published' AND o.consent_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible';
 IF NOT FOUND THEN RAISE EXCEPTION 'Publication target unavailable' USING ERRCODE='P0002';END IF;
 IF NEW.comment_id IS NOT NULL THEN
  SELECT c.disclosure_audience INTO comment_audience FROM private.saker_publication_comments c
  WHERE c.post_id=NEW.post_id AND c.comment_id=NEW.comment_id AND c.deleted_at IS NULL
   AND private.saker_publication_comment_view(NEW.owner_id,c.post_id,c.comment_id) IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
  audience:=private.saker_publication_narrow_audience(audience,comment_audience);
 END IF;
 NEW.admitted_revision:=head_revision;NEW.disclosure_audience:=audience;NEW.disclosure_owner_id:=post_owner;RETURN NEW;
END $$;

CREATE FUNCTION public.saker_publication_comment_create_v2(p_owner uuid,p_session uuid,p_post uuid,p_expected integer,p_request uuid,p_body text,p_parent uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;prior private.saker_publication_comments;digest text;parent_author uuid;new_comment uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_expected IS NULL OR p_expected<1 OR p_post IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_body IS NULL OR char_length(p_body) NOT BETWEEN 1 AND 2000 OR octet_length(p_body)>8000 OR btrim(p_body,E' \t\r\n')='' OR translate(p_body,E'\t\n\r','') ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid publication comment' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',2,'kind','comment_create','post_id',p_post,'expected_revision',p_expected,'parent_comment_id',p_parent,'body',p_body)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_comments WHERE author_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.post_id<>p_post OR prior.request_sha256<>digest THEN RAISE EXCEPTION 'Comment request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_comment_receipt(p_owner,p_request);
 END IF;
 -- Serialize bounded author admission before publication (same order as prepare).
 INSERT INTO private.saker_publication_actors(owner_id) VALUES(p_owner) ON CONFLICT(owner_id) DO NOTHING;
 PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 -- Recipient FK locks precede publication locks, including account-deletion cascades.
 PERFORM 1 FROM auth.users WHERE id IN(
  SELECT owner_id FROM private.saker_publication_operations WHERE post_id=p_post
  UNION SELECT author_id FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_parent
 ) ORDER BY id FOR SHARE;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 SELECT * INTO prior FROM private.saker_publication_comments WHERE author_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.post_id<>p_post OR prior.request_sha256<>digest THEN RAISE EXCEPTION 'Comment request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_comment_receipt(p_owner,p_request);
 END IF;
 IF publication.post_id IS NULL OR NOT private.saker_publication_engagement_available_v2(p_owner,p_post,NULL,NULL) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 IF publication.content_revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Publication revision conflict' USING ERRCODE='23505';END IF;
 -- Retained tombstones count too; exact receipts above always remain recoverable.
 IF (SELECT count(*) FROM private.saker_publication_comments WHERE author_id=p_owner)>=16384 OR (SELECT count(*) FROM private.saker_publication_comments WHERE post_id=p_post)>=4096 THEN RAISE EXCEPTION 'Comment quota exceeded' USING ERRCODE='54000';END IF;
 IF p_parent IS NOT NULL THEN
  SELECT author_id INTO parent_author FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_parent AND deleted_at IS NULL AND moderation_state='visible' AND requested_parent_id IS NULL;
  IF NOT FOUND OR NOT private.saker_publication_visible(p_owner,parent_author,'public') THEN RAISE EXCEPTION 'Parent comment unavailable' USING ERRCODE='P0002';END IF;
 END IF;
 INSERT INTO private.saker_publication_comments(post_id,author_id,request_id,request_sha256,parent_comment_id,requested_parent_id,body) VALUES(p_post,p_owner,p_request,digest,p_parent,p_parent,p_body) RETURNING comment_id INTO new_comment;
 IF publication.owner_id<>p_owner THEN
  INSERT INTO private.saker_publication_notifications(recipient_id,author_id,post_id,comment_id,source_comment_id,kind) VALUES(publication.owner_id,p_owner,p_post,new_comment,new_comment,'comment');
 END IF;
 IF p_parent IS NOT NULL AND parent_author<>p_owner AND parent_author<>publication.owner_id THEN
  INSERT INTO private.saker_publication_notifications(recipient_id,author_id,post_id,comment_id,source_comment_id,kind) VALUES(parent_author,p_owner,p_post,new_comment,new_comment,'reply');
 END IF;
 RETURN private.saker_publication_comment_receipt(p_owner,p_request);
END $$;

CREATE FUNCTION public.saker_publication_like_v2(p_owner uuid,p_session uuid,p_post uuid,p_expected integer,p_request uuid,p_comment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE prior private.saker_publication_reactions;digest text;recipient uuid;reaction uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_expected IS NULL OR p_expected<1 OR p_post IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid publication Like' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',2,'kind','like','post_id',p_post,'expected_revision',p_expected,'comment_id',p_comment)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_reactions WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Like request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_reaction_receipt(p_owner,p_request);
 END IF;
 -- Same author admission -> publication order as publication prepare/comments.
 INSERT INTO private.saker_publication_actors(owner_id) VALUES(p_owner) ON CONFLICT(owner_id) DO NOTHING;
 PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 -- Recipient FK locks precede publication locks, including account-deletion cascades.
 PERFORM 1 FROM auth.users WHERE id IN(
  SELECT owner_id FROM private.saker_publication_operations WHERE post_id=p_post
  UNION SELECT author_id FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment
 ) ORDER BY id FOR SHARE;
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 SELECT * INTO prior FROM private.saker_publication_reactions WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Like request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_reaction_receipt(p_owner,p_request);
 END IF;
 IF NOT private.saker_publication_engagement_available_v2(p_owner,p_post,p_comment,NULL) THEN RAISE EXCEPTION 'Publication target unavailable' USING ERRCODE='P0002';END IF;
 IF NOT EXISTS(SELECT 1 FROM private.saker_publication_operations WHERE post_id=p_post AND content_revision=p_expected) THEN RAISE EXCEPTION 'Publication revision conflict' USING ERRCODE='23505';END IF;
 IF (SELECT count(*) FROM private.saker_publication_reactions WHERE owner_id=p_owner)>=32768 OR (SELECT count(*) FROM private.saker_publication_reactions WHERE post_id=p_post)>=8192 THEN RAISE EXCEPTION 'Like quota exceeded' USING ERRCODE='54000';END IF;
 IF p_comment IS NULL THEN SELECT owner_id INTO recipient FROM private.saker_publication_operations WHERE post_id=p_post;
 ELSE SELECT author_id INTO recipient FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment;END IF;
 INSERT INTO private.saker_publication_reactions(owner_id,post_id,comment_id,request_id,request_sha256) VALUES(p_owner,p_post,p_comment,p_request,digest) RETURNING reaction_id INTO reaction;
 IF recipient<>p_owner THEN
  INSERT INTO private.saker_publication_notifications(recipient_id,author_id,post_id,comment_id,reaction_id,kind) VALUES(recipient,p_owner,p_post,p_comment,reaction,CASE WHEN p_comment IS NULL THEN 'post_like' ELSE 'comment_like' END);
 END IF;
 RETURN private.saker_publication_reaction_receipt(p_owner,p_request);
END $$;

CREATE FUNCTION public.saker_publication_report_v2(p_owner uuid,p_session uuid,p_post uuid,p_expected integer,p_request uuid,p_reason text,p_note text DEFAULT NULL,p_comment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE prior private.saker_publication_report_requests;existing private.saker_publication_report_cases;
 publication private.saker_publication_operations;target private.saker_publication_comments;
 digest text;target_owner uuid;publication_owner uuid;visible jsonb;evidence jsonb;report uuid;made boolean:=false;status_snapshot text;instant timestamptz;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_expected IS NULL OR p_expected<1 OR p_post IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_reason IS NULL OR p_reason NOT IN ('spam','harassment','hate','nudity','violence','self_harm','misinformation','impersonation','other') OR(p_note IS NOT NULL AND(char_length(p_note) NOT BETWEEN 1 AND 1000 OR octet_length(p_note)>4000 OR p_note<>btrim(p_note,E' \t\r\n') OR translate(p_note,E'\t\n\r','') ~ '[[:cntrl:]]' OR p_note ~ U&'[\007F-\009F\202A-\202E\2066-\2069]')) THEN RAISE EXCEPTION 'Invalid publication report' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',2,'expected_revision',p_expected,'kind','report','post_id',p_post,'comment_id',p_comment,'reason',p_reason,'note',p_note)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Report request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_report_receipt(p_owner,p_request);
 END IF;
 -- No actor allocation and no Auth UPDATE lock: reciprocal reports must not
 -- upgrade locks on each other's accounts. Hash collision only serializes work.
 PERFORM pg_advisory_xact_lock(hashtextextended('saker-publication-report:'||p_owner::text,0));
 SELECT * INTO prior FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Report request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_report_receipt(p_owner,p_request);
 END IF;
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF(SELECT count(*) FROM private.saker_publication_report_requests WHERE owner_id=p_owner)>=32768 THEN RAISE EXCEPTION 'Report request quota exceeded' USING ERRCODE='54000';END IF;
 SELECT * INTO existing FROM private.saker_publication_report_cases WHERE reporter_id=p_owner AND post_id=p_post AND comment_id IS NOT DISTINCT FROM p_comment AND status IN ('open','under_review');
 IF FOUND THEN target_owner:=existing.target_owner_id;publication_owner:=existing.publication_owner_id;
 ELSE
  SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post;
  IF NOT FOUND THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
  publication_owner:=publication.owner_id;
  IF p_comment IS NULL THEN target_owner:=publication_owner;
  ELSE
   SELECT * INTO target FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment;
   IF NOT FOUND THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
   target_owner:=target.author_id;
  END IF;
 END IF;
 PERFORM 1 FROM auth.users WHERE id IN(p_owner,target_owner,publication_owner) ORDER BY id FOR SHARE;
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 -- Lock publication/comment before case rows even for an old duplicate.
 -- Current visibility is not required for that existing private relationship.
 -- UPDATE serializes the retained per-post case bound across reporters.
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 IF p_comment IS NOT NULL THEN PERFORM 1 FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment FOR SHARE;END IF;
 -- Existing own open cases allow a duplicate acknowledgment after revocation,
 -- without recopying evidence, changing the note or revealing new target data.
 SELECT * INTO existing FROM private.saker_publication_report_cases WHERE reporter_id=p_owner AND post_id=p_post AND comment_id IS NOT DISTINCT FROM p_comment AND status IN ('open','under_review') FOR UPDATE;
 IF FOUND THEN
  IF existing.target_owner_id<>target_owner OR existing.publication_owner_id<>publication_owner THEN RAISE EXCEPTION 'Report target conflict' USING ERRCODE='23505';END IF;
  report:=existing.report_id;status_snapshot:=existing.status;
 ELSE
  SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
  IF NOT FOUND OR publication.owner_id<>publication_owner OR NOT private.saker_publication_engagement_available_v2(p_owner,p_post,NULL,NULL) THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
  IF publication.content_revision IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Publication revision conflict' USING ERRCODE='23505';END IF;
  IF p_comment IS NULL THEN
   IF target_owner<>publication.owner_id THEN RAISE EXCEPTION 'Report target conflict' USING ERRCODE='23505';END IF;
   visible:=private.saker_publication_view_v2(publication.owner_id,publication.operation_id);
   evidence:=jsonb_build_object('evidence_version',2,'kind','post','post_id',p_post,'actor_id',visible->'actor_id','publication_revision',visible->'publication_revision','projection_kind',visible#>>'{projection,kind}','caption_excerpt',left(COALESCE(visible->>'caption',''),280),'media',visible->'media');
  ELSE
   SELECT * INTO target FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment FOR SHARE;
   IF NOT FOUND OR target.author_id<>target_owner OR target.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
   visible:=private.saker_publication_comment_view_v2(p_owner,p_post,p_comment,p_expected);
   evidence:=jsonb_build_object('evidence_version',2,'kind','comment','publication_revision',p_expected,'post_id',p_post,'comment_id',p_comment,'actor_id',visible->'actor_id','parent_comment_id',visible->'parent_comment_id','comment_read_version',visible->'comment_read_version','comment_state',visible->'state','body_excerpt',left(COALESCE(visible->>'body',''),280));
  END IF;
  IF visible IS NULL THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
  IF target_owner=p_owner THEN RAISE EXCEPTION 'Cannot report own publication content' USING ERRCODE='42501';END IF;
  evidence:=evidence||jsonb_build_object('visible_sha256',encode(extensions.digest(convert_to(visible::text,'UTF8'),'sha256'),'hex'));
  instant:=clock_timestamp();
  -- Count retained new-report receipts, including purged evidence, not aliases.
  IF(SELECT count(*) FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND created AND submitted_at>=instant-interval '1 day')>=20 OR(SELECT count(*) FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND created AND submitted_at>=instant-interval '10 minutes')>=5 THEN RAISE EXCEPTION 'Report rate limit exceeded' USING ERRCODE='54000';END IF;
  IF(SELECT count(*) FROM private.saker_publication_report_cases WHERE reporter_id=p_owner)>=4096 OR(SELECT count(*) FROM private.saker_publication_report_cases WHERE post_id=p_post)>=8192 THEN RAISE EXCEPTION 'Report case quota exceeded' USING ERRCODE='54000';END IF;
  INSERT INTO private.saker_publication_report_cases(reporter_id,target_owner_id,publication_owner_id,post_id,comment_id,reason,reporter_note,evidence)VALUES(p_owner,target_owner,publication_owner,p_post,p_comment,p_reason,p_note,evidence)RETURNING report_id INTO report;
  made:=true;status_snapshot:='open';
 END IF;
 INSERT INTO private.saker_publication_report_requests(owner_id,request_id,request_sha256,report_id,post_id,comment_id,status_snapshot,created)VALUES(p_owner,p_request,digest,report,p_post,p_comment,status_snapshot,made);
 RETURN private.saker_publication_report_receipt(p_owner,p_request);
END $$;


ALTER TABLE private.saker_publication_moderation_requests ADD COLUMN content_revision integer NOT NULL DEFAULT 1 CHECK(content_revision BETWEEN 1 AND 2147483647);

CREATE OR REPLACE FUNCTION public.saker_publication_report_moderation(p_owner uuid,p_session uuid,p_report uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target private.saker_publication_report_cases;publication private.saker_publication_operations;comment private.saker_publication_comments;state text;revision integer;available boolean;granted boolean;
BEGIN
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'reports_read');
 IF p_report IS NULL THEN RAISE EXCEPTION 'Invalid moderation target' USING ERRCODE='22023';END IF;
 SELECT * INTO target FROM private.saker_publication_report_cases WHERE report_id=p_report;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=target.post_id AND owner_id=target.publication_owner_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
 state:=publication.moderation_state;revision:=publication.moderation_revision;
 available:=publication.current_edit_operation_id IS NULL AND publication.content_revision=1 AND publication.state='published' AND publication.consent_revision=1 AND publication.withdrawn_at IS NULL;
 IF target.comment_id IS NOT NULL THEN
  SELECT * INTO comment FROM private.saker_publication_comments WHERE post_id=target.post_id AND comment_id=target.comment_id AND author_id=target.target_owner_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
  state:=comment.moderation_state;revision:=comment.moderation_revision;available:=available AND comment.deleted_at IS NULL;
 END IF;
 SELECT EXISTS(SELECT 1 FROM private.saker_publication_operator_grants WHERE operator_id=p_owner AND capability='publications_moderate')INTO granted;
 RETURN jsonb_build_object('moderation_version',1,'report_id',target.report_id,'report_revision',target.revision,'post_id',target.post_id,'comment_id',target.comment_id,'revision',revision,'state',state,'can_hide',granted AND available AND state='visible','can_restore',granted AND available AND state='hidden');
END $$;

CREATE FUNCTION public.saker_publication_report_moderation_v2(p_owner uuid,p_session uuid,p_report uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target private.saker_publication_report_cases;publication private.saker_publication_operations;comment private.saker_publication_comments;state text;revision integer;available boolean;granted boolean;
BEGIN
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'reports_read');
 IF p_report IS NULL THEN RAISE EXCEPTION 'Invalid moderation target' USING ERRCODE='22023';END IF;
 SELECT * INTO target FROM private.saker_publication_report_cases WHERE report_id=p_report;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=target.post_id AND owner_id=target.publication_owner_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
 state:=publication.moderation_state;revision:=publication.moderation_revision;
 available:=publication.state='published' AND publication.consent_revision=1 AND publication.withdrawn_at IS NULL;
 IF target.comment_id IS NOT NULL THEN
  SELECT * INTO comment FROM private.saker_publication_comments WHERE post_id=target.post_id AND comment_id=target.comment_id AND author_id=target.target_owner_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
  state:=comment.moderation_state;revision:=comment.moderation_revision;available:=available AND comment.deleted_at IS NULL;
 END IF;
 SELECT EXISTS(SELECT 1 FROM private.saker_publication_operator_grants WHERE operator_id=p_owner AND capability='publications_moderate')INTO granted;
 RETURN jsonb_build_object('moderation_version',2,'publication_revision',publication.content_revision,'report_id',target.report_id,'report_revision',target.revision,'post_id',target.post_id,'comment_id',target.comment_id,'revision',revision,'state',state,'can_hide',granted AND available AND state='visible','can_restore',granted AND available AND state='hidden');
END $$;

CREATE FUNCTION private.saker_publication_moderation_receipt_v2(p_owner uuid,p_request uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('moderation_version',2,'publication_revision',r.content_revision,'request_id',r.request_id,'report_id',r.report_id,'report_revision',r.report_revision,'post_id',r.post_id,'comment_id',r.comment_id,'revision',r.result_revision,'state',r.result_state,'action',r.action,'moderated_at',to_char(r.moderated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))FROM private.saker_publication_moderation_requests r WHERE operator_id=p_owner AND request_id=p_request;
$$;

CREATE OR REPLACE FUNCTION public.saker_publication_report_moderate(p_owner uuid,p_session uuid,p_report uuid,p_request uuid,p_expected_report_revision integer,p_expected_revision integer,p_action text,p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE digest text;prior private.saker_publication_moderation_requests;hint private.saker_publication_report_cases;target private.saker_publication_report_cases;publication private.saker_publication_operations;comment private.saker_publication_comments;target_state text;revision integer;instant timestamptz;
BEGIN
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'reports_read');
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'publications_moderate');
 IF p_report IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_expected_report_revision IS NULL OR p_expected_report_revision NOT BETWEEN 1 AND 1000000 OR p_expected_revision IS NULL OR p_expected_revision NOT BETWEEN 1 AND 999999 OR p_action IS NULL OR p_action NOT IN('hide','restore')OR(p_note IS NOT NULL AND(char_length(p_note)NOT BETWEEN 1 AND 1000 OR octet_length(p_note)>4000 OR p_note<>btrim(p_note,E' \t\r\n')OR translate(p_note,E'\t\n\r','')~'[[:cntrl:]]'OR p_note~U&'[\007F-\009F\202A-\202E\2066-\2069]'))THEN RAISE EXCEPTION 'Invalid moderation command' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',1,'report_id',p_report,'request_id',p_request,'expected_report_revision',p_expected_report_revision,'expected_revision',p_expected_revision,'action',p_action,'note',p_note)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_moderation_requests WHERE operator_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Moderation request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_moderation_receipt(p_owner,p_request);
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('saker-publication-moderation:'||p_owner::text,0));
 SELECT * INTO prior FROM private.saker_publication_moderation_requests WHERE operator_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Moderation request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_moderation_receipt(p_owner,p_request);
 END IF;
 IF(SELECT count(*)FROM private.saker_publication_moderation_requests WHERE operator_id=p_owner)>=32768 THEN RAISE EXCEPTION 'Moderation request quota exceeded' USING ERRCODE='54000';END IF;
 SELECT * INTO hint FROM private.saker_publication_report_cases WHERE report_id=p_report;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 -- Auth precedes publication, then comment, then report, as for intake. Triage
 -- takes only Auth then report and never asks for content locks afterwards.
 PERFORM id FROM auth.users WHERE id=ANY(ARRAY[p_owner,hint.reporter_id,hint.target_owner_id,hint.publication_owner_id])ORDER BY id FOR SHARE;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=hint.post_id AND owner_id=hint.publication_owner_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
 IF hint.comment_id IS NOT NULL THEN
  SELECT * INTO comment FROM private.saker_publication_comments WHERE post_id=hint.post_id AND comment_id=hint.comment_id AND author_id=hint.target_owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
 END IF;
 SELECT * INTO target FROM private.saker_publication_report_cases WHERE report_id=p_report FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 IF(target.reporter_id,target.target_owner_id,target.publication_owner_id,target.post_id,target.comment_id)IS DISTINCT FROM(hint.reporter_id,hint.target_owner_id,hint.publication_owner_id,hint.post_id,hint.comment_id)THEN RAISE EXCEPTION 'Moderation target conflict' USING ERRCODE='P4001';END IF;
 target_state:=CASE WHEN target.comment_id IS NULL THEN publication.moderation_state ELSE comment.moderation_state END;
 revision:=CASE WHEN target.comment_id IS NULL THEN publication.moderation_revision ELSE comment.moderation_revision END;
 IF target.revision<>p_expected_report_revision OR revision<>p_expected_revision OR (p_action='hide' AND target_state<>'visible') OR(p_action='restore' AND target_state<>'hidden') OR publication.current_edit_operation_id IS NOT NULL OR publication.content_revision<>1 OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR(target.comment_id IS NOT NULL AND comment.deleted_at IS NOT NULL)THEN RAISE EXCEPTION 'Moderation revision/transition refused' USING ERRCODE='P4001';END IF;
 instant:=date_trunc('milliseconds',clock_timestamp());target_state:=CASE WHEN p_action='hide' THEN 'hidden' ELSE 'visible' END;
 INSERT INTO private.saker_publication_moderation_requests(operator_id,request_id,request_sha256,report_id,report_revision,post_id,comment_id,action,result_revision,result_state,moderated_at)VALUES(p_owner,p_request,digest,p_report,target.revision,target.post_id,target.comment_id,p_action,revision+1,target_state,instant);
 IF p_note IS NOT NULL THEN INSERT INTO private.saker_publication_moderation_notes(operator_id,request_id,report_id,review_note)VALUES(p_owner,p_request,p_report,p_note);END IF;
 IF target.comment_id IS NULL THEN UPDATE private.saker_publication_operations SET moderation_state=target_state,moderation_revision=revision+1 WHERE post_id=target.post_id;
 ELSE UPDATE private.saker_publication_comments SET moderation_state=target_state,moderation_revision=revision+1 WHERE post_id=target.post_id AND comment_id=target.comment_id;END IF;
 RETURN private.saker_publication_moderation_receipt(p_owner,p_request);
END $$;

CREATE FUNCTION public.saker_publication_report_moderate_v2(p_owner uuid,p_session uuid,p_report uuid,p_request uuid,p_expected_report_revision integer,p_expected_revision integer,p_expected_content_revision integer,p_action text,p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE digest text;prior private.saker_publication_moderation_requests;hint private.saker_publication_report_cases;target private.saker_publication_report_cases;publication private.saker_publication_operations;comment private.saker_publication_comments;target_state text;revision integer;instant timestamptz;
BEGIN
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'reports_read');
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'publications_moderate');
 IF p_expected_content_revision IS NULL OR p_expected_content_revision<1 OR p_report IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_expected_report_revision IS NULL OR p_expected_report_revision NOT BETWEEN 1 AND 1000000 OR p_expected_revision IS NULL OR p_expected_revision NOT BETWEEN 1 AND 999999 OR p_action IS NULL OR p_action NOT IN('hide','restore')OR(p_note IS NOT NULL AND(char_length(p_note)NOT BETWEEN 1 AND 1000 OR octet_length(p_note)>4000 OR p_note<>btrim(p_note,E' \t\r\n')OR translate(p_note,E'\t\n\r','')~'[[:cntrl:]]'OR p_note~U&'[\007F-\009F\202A-\202E\2066-\2069]'))THEN RAISE EXCEPTION 'Invalid moderation command' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',2,'expected_content_revision',p_expected_content_revision,'report_id',p_report,'request_id',p_request,'expected_report_revision',p_expected_report_revision,'expected_revision',p_expected_revision,'action',p_action,'note',p_note)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_moderation_requests WHERE operator_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Moderation request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_moderation_receipt_v2(p_owner,p_request);
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('saker-publication-moderation:'||p_owner::text,0));
 SELECT * INTO prior FROM private.saker_publication_moderation_requests WHERE operator_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Moderation request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_moderation_receipt_v2(p_owner,p_request);
 END IF;
 IF(SELECT count(*)FROM private.saker_publication_moderation_requests WHERE operator_id=p_owner)>=32768 THEN RAISE EXCEPTION 'Moderation request quota exceeded' USING ERRCODE='54000';END IF;
 SELECT * INTO hint FROM private.saker_publication_report_cases WHERE report_id=p_report;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 -- Auth precedes publication, then comment, then report, as for intake. Triage
 -- takes only Auth then report and never asks for content locks afterwards.
 PERFORM id FROM auth.users WHERE id=ANY(ARRAY[p_owner,hint.reporter_id,hint.target_owner_id,hint.publication_owner_id])ORDER BY id FOR SHARE;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=hint.post_id AND owner_id=hint.publication_owner_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
 IF hint.comment_id IS NOT NULL THEN
  SELECT * INTO comment FROM private.saker_publication_comments WHERE post_id=hint.post_id AND comment_id=hint.comment_id AND author_id=hint.target_owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
 END IF;
 SELECT * INTO target FROM private.saker_publication_report_cases WHERE report_id=p_report FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 IF(target.reporter_id,target.target_owner_id,target.publication_owner_id,target.post_id,target.comment_id)IS DISTINCT FROM(hint.reporter_id,hint.target_owner_id,hint.publication_owner_id,hint.post_id,hint.comment_id)THEN RAISE EXCEPTION 'Moderation target conflict' USING ERRCODE='P4001';END IF;
 target_state:=CASE WHEN target.comment_id IS NULL THEN publication.moderation_state ELSE comment.moderation_state END;
 revision:=CASE WHEN target.comment_id IS NULL THEN publication.moderation_revision ELSE comment.moderation_revision END;
 IF target.revision<>p_expected_report_revision OR revision<>p_expected_revision OR (p_action='hide' AND target_state<>'visible') OR(p_action='restore' AND target_state<>'hidden') OR publication.content_revision IS DISTINCT FROM p_expected_content_revision OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR(target.comment_id IS NOT NULL AND comment.deleted_at IS NOT NULL)THEN RAISE EXCEPTION 'Moderation revision/transition refused' USING ERRCODE='P4001';END IF;
 instant:=date_trunc('milliseconds',clock_timestamp());target_state:=CASE WHEN p_action='hide' THEN 'hidden' ELSE 'visible' END;
 INSERT INTO private.saker_publication_moderation_requests(operator_id,request_id,request_sha256,report_id,report_revision,post_id,comment_id,action,result_revision,result_state,moderated_at,content_revision)VALUES(p_owner,p_request,digest,p_report,target.revision,target.post_id,target.comment_id,p_action,revision+1,target_state,instant,publication.content_revision);
 IF p_note IS NOT NULL THEN INSERT INTO private.saker_publication_moderation_notes(operator_id,request_id,report_id,review_note)VALUES(p_owner,p_request,p_report,p_note);END IF;
 IF target.comment_id IS NULL THEN UPDATE private.saker_publication_operations SET moderation_state=target_state,moderation_revision=revision+1 WHERE post_id=target.post_id;
 ELSE UPDATE private.saker_publication_comments SET moderation_state=target_state,moderation_revision=revision+1 WHERE post_id=target.post_id AND comment_id=target.comment_id;END IF;
 RETURN private.saker_publication_moderation_receipt_v2(p_owner,p_request);
END $$;


CREATE FUNCTION private.saker_publication_withdrawal_receipt_v2(p_owner uuid,p_post uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('withdrawal_version',2,'publication_revision',o.withdrawal_revision,
 'actor_id',a.actor_id,'post_id',o.post_id,'withdrawal_id',o.withdrawal_id,
 'withdrawn_at',to_char(o.withdrawn_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
 WHERE o.owner_id=p_owner AND o.post_id=p_post AND o.withdrawn_at IS NOT NULL AND o.withdrawal_revision=o.content_revision::bigint+1;
$$;
CREATE FUNCTION public.saker_publication_withdraw_v2(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 -- Existing irreversible owner/session/post lock transaction; its legacy ACK
 -- remains fixed wire v1. V2 exposes the actual terminal head revision.
 PERFORM public.saker_publication_withdraw(p_owner,p_session,p_post);
 RETURN private.saker_publication_withdrawal_receipt_v2(p_owner,p_post);
END $$;
CREATE FUNCTION public.saker_publication_withdrawal_status_v2(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid withdrawal target' USING ERRCODE='22023';END IF;
 result:=private.saker_publication_withdrawal_receipt_v2(p_owner,p_post);
 IF result IS NULL THEN RAISE EXCEPTION 'Withdrawal unavailable' USING ERRCODE='P0002';END IF;RETURN result;
END $$;

-- All new and replaced entrypoints retain deliberate closed privileges.
REVOKE ALL ON FUNCTION private.saker_publication_current(uuid,uuid),
 private.saker_publication_edit_receipt(uuid,uuid),
 private.saker_publication_reserve(uuid,jsonb),
 public.saker_publication_prepare(uuid,uuid,uuid,text),
 public.saker_publication_edit_prepare(uuid,uuid,uuid,uuid,integer,text),
 public.saker_publication_edit_status(uuid,uuid,uuid),
 public.saker_publication_edit_put_image(uuid,uuid,uuid,integer,text),
 public.saker_publication_edit_commit(uuid,uuid,uuid,uuid,integer,text),
 public.saker_routine_templates(uuid,uuid,uuid,integer,uuid),
 public.saker_routine_template(uuid,uuid,uuid),
 public.saker_routine_template_actor(uuid,uuid,uuid),
 private.saker_publication_view(uuid,uuid),
 public.saker_profile_publications(uuid,uuid,uuid,integer,uuid),
 public.saker_publication_read(uuid,uuid,uuid),
 public.saker_publication_asset_read(uuid,uuid,uuid,uuid),
 private.saker_publication_engagement_available(uuid,uuid,uuid),
 public.saker_publication_comment_create(uuid,uuid,uuid,uuid,text,uuid),
 public.saker_publication_comment_read(uuid,uuid,uuid,uuid),
 public.saker_publication_comments(uuid,uuid,uuid,integer,uuid),
 public.saker_publication_comment_root(uuid,uuid,uuid,uuid),
 public.saker_publication_report(uuid,uuid,uuid,uuid,text,text,uuid),
 public.saker_publication_withdraw(uuid,uuid,uuid),
 private.saker_publication_current_media(uuid,uuid),
 private.saker_publication_view_v2(uuid,uuid),
 public.saker_publication_edit_head(uuid,uuid,uuid),
 public.saker_publication_read_v2(uuid,uuid,uuid),
 public.saker_publication_asset_read_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_profile_publications_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_routine_templates_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_routine_template_v2(uuid,uuid,uuid),
 public.saker_routine_template_actor_v2(uuid,uuid,uuid),
 private.saker_publication_engagement_available_v2(uuid,uuid,uuid,integer),
 private.saker_publication_comment_view_v2(uuid,uuid,uuid,integer),
 public.saker_publication_comment_read_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_publication_comments_v2(uuid,uuid,uuid,integer,integer,uuid),
 public.saker_publication_comment_root_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_publication_engagement_v2(uuid,uuid,uuid,integer,uuid),
 private.saker_publication_notification_view_v2(uuid,uuid),
 public.saker_publication_notifications_v2(uuid,uuid,integer,uuid),
 public.saker_publication_notification_count_v2(uuid,uuid),
 public.saker_publication_notification_read_v2(uuid,uuid,uuid),
 private.saker_publication_stamp_comment_audience(),
 private.saker_publication_stamp_reaction_audience(),
 public.saker_publication_comment_create_v2(uuid,uuid,uuid,integer,uuid,text,uuid),
 public.saker_publication_like_v2(uuid,uuid,uuid,integer,uuid,uuid),
 public.saker_publication_report_v2(uuid,uuid,uuid,integer,uuid,text,text,uuid),
 public.saker_publication_report_moderation(uuid,uuid,uuid),
 public.saker_publication_report_moderation_v2(uuid,uuid,uuid),
 private.saker_publication_moderation_receipt_v2(uuid,uuid),
 public.saker_publication_report_moderate(uuid,uuid,uuid,uuid,integer,integer,text,text),
 public.saker_publication_report_moderate_v2(uuid,uuid,uuid,uuid,integer,integer,integer,text,text),
 private.saker_publication_withdrawal_receipt_v2(uuid,uuid),
 public.saker_publication_withdraw_v2(uuid,uuid,uuid),
 public.saker_publication_withdrawal_status_v2(uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_prepare(uuid,uuid,uuid,text),
 public.saker_publication_edit_prepare(uuid,uuid,uuid,uuid,integer,text),
 public.saker_publication_edit_status(uuid,uuid,uuid),
 public.saker_publication_edit_put_image(uuid,uuid,uuid,integer,text),
 public.saker_publication_edit_commit(uuid,uuid,uuid,uuid,integer,text),
 public.saker_routine_templates(uuid,uuid,uuid,integer,uuid),
 public.saker_routine_template(uuid,uuid,uuid),
 public.saker_routine_template_actor(uuid,uuid,uuid),
 public.saker_profile_publications(uuid,uuid,uuid,integer,uuid),
 public.saker_publication_read(uuid,uuid,uuid),
 public.saker_publication_asset_read(uuid,uuid,uuid,uuid),
 public.saker_publication_comment_create(uuid,uuid,uuid,uuid,text,uuid),
 public.saker_publication_comment_read(uuid,uuid,uuid,uuid),
 public.saker_publication_comments(uuid,uuid,uuid,integer,uuid),
 public.saker_publication_comment_root(uuid,uuid,uuid,uuid),
 public.saker_publication_report(uuid,uuid,uuid,uuid,text,text,uuid),
 public.saker_publication_withdraw(uuid,uuid,uuid),
 public.saker_publication_edit_head(uuid,uuid,uuid),
 public.saker_publication_read_v2(uuid,uuid,uuid),
 public.saker_publication_asset_read_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_profile_publications_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_routine_templates_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_routine_template_v2(uuid,uuid,uuid),
 public.saker_routine_template_actor_v2(uuid,uuid,uuid),
 public.saker_publication_comment_read_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_publication_comments_v2(uuid,uuid,uuid,integer,integer,uuid),
 public.saker_publication_comment_root_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_publication_engagement_v2(uuid,uuid,uuid,integer,uuid),
 public.saker_publication_notifications_v2(uuid,uuid,integer,uuid),
 public.saker_publication_notification_count_v2(uuid,uuid),
 public.saker_publication_notification_read_v2(uuid,uuid,uuid),
 public.saker_publication_comment_create_v2(uuid,uuid,uuid,integer,uuid,text,uuid),
 public.saker_publication_like_v2(uuid,uuid,uuid,integer,uuid,uuid),
 public.saker_publication_report_v2(uuid,uuid,uuid,integer,uuid,text,text,uuid),
 public.saker_publication_report_moderation(uuid,uuid,uuid),
 public.saker_publication_report_moderation_v2(uuid,uuid,uuid),
 public.saker_publication_report_moderate(uuid,uuid,uuid,uuid,integer,integer,text,text),
 public.saker_publication_report_moderate_v2(uuid,uuid,uuid,uuid,integer,integer,integer,text,text),
 public.saker_publication_withdraw_v2(uuid,uuid,uuid),
 public.saker_publication_withdrawal_status_v2(uuid,uuid,uuid)
 TO saker_publication_executor;

NOTIFY pgrst, 'reload schema';
COMMIT;
