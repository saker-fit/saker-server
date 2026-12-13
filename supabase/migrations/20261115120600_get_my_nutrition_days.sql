-- Forward only (small database window, item 7): per-day nutrition totals for
-- the signed-in account, for the website's calendar and history views.
--
-- public.get_my_nutrition_days(p_from date, p_to date) RETURNS jsonb
--   SECURITY INVOKER, empty search_path, EXECUTE for authenticated only.
--   Runs with the caller's privileges, so food_logs' fl_select policy
--   (auth.uid() = user_id), user_profiles' own-row policy and the
--   saker_live_account fence all apply; it also filters on auth.uid().
--   Refusals, all SQLSTATE 22023: a NULL bound, p_to before p_from, or more
--   than 400 days (p_to - p_from + 1 > 400). No identity: 42501.
--
-- Day rule (matches the app): a food log belongs to the calendar day of its
-- logged_at in a local time zone, midnight to midnight, with no day-start
-- offset. The app filters logged_at >= local midnight of the start day and
-- < local midnight after the end day in the DEVICE time zone
-- (SupabaseDataService._applyFoodLogDateRange, lib/services/supabase_service.dart).
-- A server has no device, so this uses the profile time zone resolved like
-- the other server reads: public.saker_timezone_or_utc(user_profiles.timezone)
-- (the exact tz name when Postgres knows it, otherwise UTC). The two agree
-- whenever the profile zone is the device zone. food_logs has no soft-delete
-- or quarantine column; the app sums every row, and so does this.
--
-- Result (only days with at least one entry, ascending):
--   {"timezone": text,
--    "days": [{"date": "YYYY-MM-DD", "calories": n, "protein_g": n,
--              "carbs_g": n, "fat_g": n, "entries": int}]}
-- food_logs stores nutrients per unit and the logged amount in quantity
-- (NOT NULL, default 1.0, 0 < quantity <= 1000). Like the app (meal_grouping,
-- the dashboard totals and the calendar all total value * quantity),
-- calories, protein_g, carbs_g and fat_g are sums of column * quantity,
-- unrounded double precision.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.get_my_nutrition_days(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_zone text;
  v_days jsonb;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL THEN
    RAISE EXCEPTION 'Both dates are required.' USING ERRCODE = '22023';
  END IF;
  IF p_to < p_from THEN
    RAISE EXCEPTION 'The end date is before the start date.' USING ERRCODE = '22023';
  END IF;
  IF p_to - p_from + 1 > 400 THEN
    RAISE EXCEPTION 'The range is longer than 400 days.' USING ERRCODE = '22023';
  END IF;

  v_zone := public.saker_timezone_or_utc(
    (SELECT profile.timezone FROM public.user_profiles AS profile WHERE profile.id = v_user));

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'date', pg_catalog.to_char(d.day, 'YYYY-MM-DD'),
           'calories', d.calories,
           'protein_g', d.protein_g,
           'carbs_g', d.carbs_g,
           'fat_g', d.fat_g,
           'entries', d.entries
         ) ORDER BY d.day), '[]'::jsonb)
    INTO v_days
    FROM (
      SELECT (fl.logged_at AT TIME ZONE v_zone)::date AS day,
             sum(fl.calories * fl.quantity) AS calories,
             sum(fl.protein_g * fl.quantity) AS protein_g,
             sum(fl.carbs_g * fl.quantity) AS carbs_g,
             sum(fl.fat_g * fl.quantity) AS fat_g,
             count(*)::integer AS entries
        FROM public.food_logs AS fl
       WHERE fl.user_id = v_user
         AND fl.logged_at >= (p_from::timestamp AT TIME ZONE v_zone)
         AND fl.logged_at < ((p_to + 1)::timestamp AT TIME ZONE v_zone)
       GROUP BY 1
    ) AS d;

  RETURN jsonb_build_object('timezone', v_zone, 'days', v_days);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_my_nutrition_days(date, date)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT EXECUTE ON FUNCTION public.get_my_nutrition_days(date, date) TO authenticated;
COMMENT ON FUNCTION public.get_my_nutrition_days(date, date) IS
  'Caller-only daily food totals (value * quantity) by logged_at local date in the profile time zone (saker_timezone_or_utc); '
  'days with entries only, ascending; at most 400 days; SECURITY INVOKER so food_logs RLS applies.';

DO $postcheck$
BEGIN
  IF has_function_privilege('anon', 'public.get_my_nutrition_days(date,date)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_my_nutrition_days(date,date)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.get_my_nutrition_days(date,date)', 'EXECUTE')
     OR (SELECT prosecdef FROM pg_catalog.pg_proc
          WHERE oid = 'public.get_my_nutrition_days(date,date)'::regprocedure) THEN
    RAISE EXCEPTION 'get_my_nutrition_days grants or security mode are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
