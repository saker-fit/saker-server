-- Local synthetic forward extension. No actor creation or federation opt-in.
BEGIN;
CREATE FUNCTION public.saker_routine_template_actor(p_owner uuid,p_session uuid,p_profile uuid)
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
      WHERE o.owner_id=a.owner_id AND o.state='published' AND o.consent_revision=1
        AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
        AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience));
  RETURN jsonb_build_object('actor_lookup_version',1,'profile_user_id',p_profile,'actor_id',actor);
END $$;
REVOKE ALL ON FUNCTION public.saker_routine_template_actor(uuid,uuid,uuid)
FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_routine_template_actor(uuid,uuid,uuid)
TO saker_publication_executor;
COMMENT ON FUNCTION public.saker_routine_template_actor(uuid,uuid,uuid) IS
  'Authenticated template-navigation bridge, not a public actor directory. Target profile UUID is a selector only; disclose an opaque existing actor only for a currently visible consented template. Missing, prepared/private-only and denied targets all return null. No actor creation or federation consent changes.';
NOTIFY pgrst,'reload schema';
COMMIT;
