-- Forward only: the app can tell that something has a post.
--
-- Review of build 142: signed-in people have no table access to user_posts (every read goes through
-- functions), but three reads ran as the person and always failed: the check before deleting an
-- activity, so nobody was told that its post goes too, and the two lookups behind "View post" on a
-- workout and the heart-rate zones saved with a post.
--
-- 1. health_activity_delete_impact reads as its owner. It already answers only for the caller's own
--    activity. Installed apps are repaired by this alone. A post the person deleted earlier no
--    longer counts.
-- 2. get_my_post_for answers for the caller's own live post of one workout or activity.
-- Running this file again changes nothing.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.health_activity_delete_impact(p_activity_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.health_activities AS a
    WHERE a.id = p_activity_id AND a.user_id = v_uid
  ) THEN
    RAISE EXCEPTION 'Activity not found.' USING ERRCODE = 'P0002';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'has_post', EXISTS (
      SELECT 1 FROM public.user_posts AS p
      WHERE p.activity_id = p_activity_id AND p.user_id = v_uid AND NOT p.deleted
    ),
    'completes_planned_workout', EXISTS (
      SELECT 1 FROM public.planned_workouts AS pw
      WHERE pw.completed_health_activity_id = p_activity_id AND pw.user_id = v_uid
    ),
    'linked_passport_entry', EXISTS (
      SELECT 1 FROM public.user_event_participations AS uep
      WHERE uep.linked_activity_id = p_activity_id AND uep.user_id = v_uid
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.health_activity_delete_impact(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.health_activity_delete_impact(bigint) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_my_post_for(p_workout_id bigint DEFAULT NULL, p_activity_id bigint DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = '42501';
  END IF;
  IF (p_workout_id IS NULL) = (p_activity_id IS NULL) THEN
    RAISE EXCEPTION 'Choose a workout or an activity.' USING ERRCODE = '22023';
  END IF;
  RETURN (
    SELECT pg_catalog.jsonb_build_object('post_id', p.id, 'hr_zone_data', p.hr_zone_data)
      FROM public.user_posts AS p
     WHERE p.user_id = v_uid AND NOT p.deleted
       AND (p.workout_id = p_workout_id OR p.activity_id = p_activity_id)
     LIMIT 1
  );
END;
$function$;
COMMENT ON FUNCTION public.get_my_post_for(bigint, bigint) IS
  'The caller''s own live post of one workout or activity (post_id, hr_zone_data), or null.';
REVOKE ALL ON FUNCTION public.get_my_post_for(bigint, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_post_for(bigint, bigint) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
