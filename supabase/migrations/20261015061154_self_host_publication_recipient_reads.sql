-- Local synthetic recipient extension for separately consented publications.
-- No legacy user_posts/private fitness IDs, source attachments or federation.
BEGIN;
CREATE INDEX saker_publication_recipient_order
ON private.saker_publication_operations(owner_id,published_at DESC,post_id DESC)
WHERE state='published';

CREATE FUNCTION private.saker_publication_visible(p_recipient uuid,p_author uuid,p_audience text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  -- Existing shared visibility checks include both suspensions, author account,
  -- bilateral blocks and live accepted follows. Private publications are owner-only.
  SELECT private.saker_routine_template_visible(p_recipient,p_author,
    CASE WHEN p_audience='private' AND p_recipient=p_author THEN 'public' ELSE p_audience END);
$$;
CREATE FUNCTION private.saker_publication_view(p_author uuid,p_operation uuid)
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
  WHERE o.owner_id=p_author AND o.operation_id=p_operation AND o.state='published'
    AND o.consent_revision=1 AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template');
$$;
REVOKE ALL ON FUNCTION private.saker_publication_visible(uuid,uuid,text),
private.saker_publication_view(uuid,uuid)
FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;

CREATE FUNCTION public.saker_profile_publications(p_owner uuid,p_session uuid,p_profile uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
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
    WHERE o.owner_id=p_profile AND o.post_id=p_before AND o.state='published'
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
    WHERE o.owner_id=p_profile AND o.state='published' AND o.consent_revision=1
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

CREATE FUNCTION public.saker_publication_read(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid publication request' USING ERRCODE='22023'; END IF;
  SELECT private.saker_publication_view(o.owner_id,o.operation_id) INTO result
  FROM private.saker_publication_operations o
  WHERE o.post_id=p_post AND o.state='published' AND o.consent_revision=1
    AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
    AND private.saker_publication_visible(p_owner,o.owner_id,o.audience);
  IF result IS NULL THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

CREATE FUNCTION public.saker_publication_asset_read(p_owner uuid,p_session uuid,p_post uuid,p_asset uuid)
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
  WHERE o.post_id=p_post AND m.asset_id=p_asset AND o.state='published' AND o.consent_revision=1
    AND m.image_bytes IS NOT NULL
    AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
    AND private.saker_publication_visible(p_owner,o.owner_id,o.audience);
  IF result IS NULL THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.saker_profile_publications(uuid,uuid,uuid,integer,uuid),
public.saker_publication_read(uuid,uuid,uuid),public.saker_publication_asset_read(uuid,uuid,uuid,uuid)
FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_profile_publications(uuid,uuid,uuid,integer,uuid),
public.saker_publication_read(uuid,uuid,uuid),public.saker_publication_asset_read(uuid,uuid,uuid,uuid)
TO saker_publication_executor;
COMMENT ON FUNCTION public.saker_profile_publications(uuid,uuid,uuid,integer,uuid) IS
  'Authenticated current-session read of approved projections by same-home profile selector. Byte-bounded ordered pages; short pages can retain a cursor. No private source IDs or operation metadata.';
COMMENT ON FUNCTION public.saker_publication_read(uuid,uuid,uuid) IS
  'Fresh recipient authority for one consented publication, independent of legacy user_posts. Owner-only private audience remains local. Previously transmitted bytes cannot be recalled.';
COMMENT ON FUNCTION public.saker_publication_asset_read(uuid,uuid,uuid,uuid) IS
  'Fresh recipient authority and exact post/asset correspondence for transformed publication PNG bytes only. No Storage path, redirect or private source attachment fallback.';
NOTIFY pgrst,'reload schema';
COMMIT;
