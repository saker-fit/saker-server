-- PROG-05: owner read/write of the share_progression opt-in.
--
-- 20261111120100_progression_engine.sql added
-- public.user_privacy_settings.share_progression (default false), but the app
-- has no client path to user_privacy_settings: update_privacy_settings only
-- merges user_profiles.privacy_settings. These two owner RPCs are the narrow,
-- versioned contract the mobile app and website use (PROGRESSION_CLIENT_CONTRACT
-- section 9). SECURITY INVOKER: the existing owner RLS policies and the
-- restrictive saker_live_account fence on user_privacy_settings decide access;
-- the functions only ever touch the caller's own row (auth.uid()).

CREATE FUNCTION public.get_progression_sharing()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_share boolean;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  SELECT s.share_progression INTO v_share
    FROM public.user_privacy_settings AS s
   WHERE s.user_id = v_user;
  RETURN jsonb_build_object(
    'schema_version', 1,
    'share_progression', coalesce(v_share, false)
  );
END;
$function$;

CREATE FUNCTION public.set_progression_sharing(p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_share boolean;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  IF p_enabled IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'p_enabled is required';
  END IF;
  INSERT INTO public.user_privacy_settings AS s (user_id, share_progression)
  VALUES (v_user, p_enabled)
  ON CONFLICT (user_id) DO UPDATE SET share_progression = excluded.share_progression
  RETURNING s.share_progression INTO v_share;
  RETURN jsonb_build_object('schema_version', 1, 'share_progression', v_share);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_progression_sharing() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_progression_sharing(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_progression_sharing() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_progression_sharing(boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.get_progression_sharing() IS
  'PROG-05: the caller''s share_progression opt-in (false when no row). '
  'Contract: docs/PROGRESSION_CLIENT_CONTRACT.md section 9.';
COMMENT ON FUNCTION public.set_progression_sharing(boolean) IS
  'PROG-05: sets the caller''s share_progression opt-in (upsert of the '
  'caller''s user_privacy_settings row under owner RLS).';

NOTIFY pgrst, 'reload schema';
