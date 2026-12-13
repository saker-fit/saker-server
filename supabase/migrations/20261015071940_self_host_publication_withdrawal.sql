-- Local synthetic forward. Monotone withdrawal, separate from historical publication acknowledgment.
BEGIN;
ALTER TABLE private.saker_publication_operations
  ADD COLUMN withdrawn_at timestamptz,
  ADD COLUMN withdrawal_id uuid,
  ADD CONSTRAINT saker_publication_withdrawal_pair CHECK
    ((withdrawn_at IS NULL) = (withdrawal_id IS NULL)),
  ADD CONSTRAINT saker_publication_withdrawal_published CHECK
    (withdrawn_at IS NULL OR (state='published' AND consent_revision=1));
CREATE UNIQUE INDEX saker_publication_withdrawal_identity
ON private.saker_publication_operations(withdrawal_id) WHERE withdrawal_id IS NOT NULL;
COMMENT ON COLUMN private.saker_publication_operations.withdrawn_at IS
  'Monotone visibility tombstone. Historical publication receipt and review stay unchanged. No client writer clears this field.';
CREATE FUNCTION private.saker_publication_withdrawal_receipt(p_owner uuid,p_post uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('withdrawal_version',1,'publication_revision',2,
    'actor_id',a.actor_id,'post_id',o.post_id,'withdrawal_id',o.withdrawal_id,
    'withdrawn_at',to_char(o.withdrawn_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
  WHERE o.owner_id=p_owner AND o.post_id=p_post AND o.withdrawn_at IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION private.saker_publication_withdrawal_receipt(uuid,uuid)
FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
CREATE FUNCTION public.saker_publication_withdraw(p_owner uuid,p_session uuid,p_post uuid)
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
    SET withdrawn_at=date_trunc('milliseconds',clock_timestamp()),withdrawal_id=gen_random_uuid()
    WHERE owner_id=p_owner AND post_id=p_post AND withdrawn_at IS NULL;
  RETURN private.saker_publication_withdrawal_receipt(p_owner,p_post);
END $$;
CREATE FUNCTION public.saker_publication_withdrawal_status(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid publication withdrawal' USING ERRCODE='22023'; END IF;
  result:=private.saker_publication_withdrawal_receipt(p_owner,p_post);
  IF result IS NULL THEN RAISE EXCEPTION 'Withdrawal unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.saker_publication_withdraw(uuid,uuid,uuid),
public.saker_publication_withdrawal_status(uuid,uuid,uuid)
FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_withdraw(uuid,uuid,uuid),
public.saker_publication_withdrawal_status(uuid,uuid,uuid) TO saker_publication_executor;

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
    WHERE a.actor_id=p_actor AND o.post_id=p_before AND o.state='published' AND o.withdrawn_at IS NULL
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
    WHERE a.actor_id=p_actor AND o.state='published' AND o.withdrawn_at IS NULL AND o.consent_revision=1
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
  WHERE o.post_id=p_post AND o.state='published' AND o.withdrawn_at IS NULL AND o.consent_revision=1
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
      WHERE o.owner_id=a.owner_id AND o.state='published' AND o.withdrawn_at IS NULL AND o.consent_revision=1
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
  WHERE o.owner_id=p_author AND o.operation_id=p_operation AND o.state='published' AND o.withdrawn_at IS NULL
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
    WHERE o.owner_id=p_profile AND o.post_id=p_before AND o.state='published' AND o.withdrawn_at IS NULL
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
    WHERE o.owner_id=p_profile AND o.state='published' AND o.withdrawn_at IS NULL AND o.consent_revision=1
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
  WHERE o.post_id=p_post AND o.state='published' AND o.withdrawn_at IS NULL AND o.consent_revision=1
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
  WHERE o.post_id=p_post AND m.asset_id=p_asset AND o.state='published' AND o.withdrawn_at IS NULL AND o.consent_revision=1
    AND m.image_bytes IS NOT NULL
    AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
    AND private.saker_publication_visible(p_owner,o.owner_id,o.audience);
  IF result IS NULL THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION private.saker_publication_view(uuid,uuid)
FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
REVOKE ALL ON FUNCTION public.saker_routine_templates(uuid,uuid,uuid,integer,uuid),
public.saker_routine_template(uuid,uuid,uuid),public.saker_routine_template_actor(uuid,uuid,uuid),
public.saker_profile_publications(uuid,uuid,uuid,integer,uuid),
public.saker_publication_read(uuid,uuid,uuid),public.saker_publication_asset_read(uuid,uuid,uuid,uuid)
FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_routine_templates(uuid,uuid,uuid,integer,uuid),
public.saker_routine_template(uuid,uuid,uuid),public.saker_routine_template_actor(uuid,uuid,uuid),
public.saker_profile_publications(uuid,uuid,uuid,integer,uuid),
public.saker_publication_read(uuid,uuid,uuid),public.saker_publication_asset_read(uuid,uuid,uuid,uuid)
TO saker_publication_executor;
NOTIFY pgrst,'reload schema';
COMMIT;
