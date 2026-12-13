-- Forward only: another athlete's earned badges, for the badge strip on their profile.
--
-- public.get_user_badges(p_user_id uuid) RETURNS jsonb
--   * signed-in callers only (42501 without auth.uid());
--   * the same rule as get_user_progression: private.progression_shared_with(caller, target),
--     so the target must have opted in with user_privacy_settings.share_progression (default
--     false), must not be socially suspended, no block either way, and the caller may see the
--     profile (public account or accepted follow). The caller always sees their own;
--   * otherwise {"schema_version":1,"visible":false} with no hint whether badges exist;
--   * returns only the highest earned tier of each active badge and the date it was reached:
--     never evidence, XP, progress toward the next tier or unearned badges;
--   * SECURITY DEFINER, search_path ''; EXECUTE for authenticated and service_role only.

BEGIN;

CREATE FUNCTION public.get_user_badges(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;
  IF p_user_id IS NULL OR NOT private.progression_shared_with(v_caller, p_user_id) THEN
    RETURN jsonb_build_object('schema_version', 1, 'visible', false);
  END IF;
  RETURN jsonb_build_object(
    'schema_version', 1,
    'visible', true,
    'badges', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'key', top.badge_id,
               'tier_index', top.tier_index,
               'achieved_on', top.achieved_on,
               'earned_at', top.earned_at)
             ORDER BY top.sort_order, top.badge_id)
        FROM (
          SELECT DISTINCT ON (ub.badge_id)
                 ub.badge_id, ub.tier_index, ub.achieved_on, ub.earned_at, d.sort_order
            FROM public.user_badges AS ub
            JOIN public.badge_definitions AS d
              ON d.key = ub.badge_id AND d.is_active
           WHERE ub.user_id = p_user_id
           ORDER BY ub.badge_id, ub.tier_index DESC
        ) AS top), '[]'::jsonb));
END;
$function$;

REVOKE ALL ON FUNCTION public.get_user_badges(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_badges(uuid) TO authenticated, service_role;
COMMENT ON FUNCTION public.get_user_badges(uuid) IS
  'Another athlete''s highest earned tier per badge, when they opted in with '
  'share_progression and the caller may see them; otherwise visible=false.';

NOTIFY pgrst, 'reload schema';
COMMIT;
