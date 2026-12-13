-- Local synthetic forward extension; production entry remains dark.
-- Reads only the separate consented template projection, never private routines.
BEGIN;
CREATE INDEX saker_publication_template_recipient_order
ON private.saker_publication_operations(owner_id,published_at DESC,post_id DESC)
WHERE state='published' AND review_json::jsonb->'projection'->>'kind'='routine_template';

CREATE FUNCTION private.saker_routine_template_visible(p_recipient uuid,p_author uuid,p_audience text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT p_audience IN ('public','followers')
    AND NOT public._is_user_socially_suspended(p_author)
    AND NOT public._is_user_socially_suspended(p_recipient)
    AND EXISTS (SELECT 1 FROM auth.users WHERE id=p_author AND NOT is_anonymous
      AND deleted_at IS NULL AND (banned_until IS NULL OR banned_until <= now()))
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks
      WHERE (blocker_id=p_recipient AND blocked_id=p_author)
         OR (blocker_id=p_author AND blocked_id=p_recipient))
    AND (p_audience='public' OR p_recipient=p_author OR EXISTS (
      SELECT 1 FROM public.user_follows WHERE follower_id=p_recipient
        AND following_id=p_author AND status='accepted'));
$$;
REVOKE ALL ON FUNCTION private.saker_routine_template_visible(uuid,uuid,text)
FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;

CREATE FUNCTION public.saker_routine_templates(p_owner uuid,p_session uuid,p_actor uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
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
    WHERE a.actor_id=p_actor AND o.post_id=p_before AND o.state='published'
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
    WHERE a.actor_id=p_actor AND o.state='published' AND o.consent_revision=1
      AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
      AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience)
      AND (p_before IS NULL OR (o.published_at,o.post_id)<(boundary_time,boundary_id))
    ORDER BY o.published_at DESC,o.post_id DESC LIMIT p_limit
  ) page;
  RETURN result;
END $$;

CREATE FUNCTION public.saker_routine_template(p_owner uuid,p_session uuid,p_post uuid)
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
  WHERE o.post_id=p_post AND o.state='published' AND o.consent_revision=1
    AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
    AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience);
  IF NOT FOUND THEN RAISE EXCEPTION 'Template unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.saker_routine_templates(uuid,uuid,uuid,integer,uuid),
public.saker_routine_template(uuid,uuid,uuid)
FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_routine_templates(uuid,uuid,uuid,integer,uuid),
public.saker_routine_template(uuid,uuid,uuid) TO saker_publication_executor;
COMMENT ON FUNCTION public.saker_routine_templates(uuid,uuid,uuid,integer,uuid) IS
  'Current-session recipient list; opaque actor/post cursor, explicit consent, live accepted-follow and bilateral-block checks. No private row/operation/media identifiers.';
COMMENT ON FUNCTION public.saker_routine_template(uuid,uuid,uuid) IS
  'Recipient-authorized immutable approved routine projection only; no private routine lookup or mutation. Revalidate on each read; previously transmitted bytes cannot be recalled.';
NOTIFY pgrst,'reload schema';
COMMIT;
