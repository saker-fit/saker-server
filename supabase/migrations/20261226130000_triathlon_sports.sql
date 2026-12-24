-- Triathlon races in Event Passport.
--
-- 1. sport_types learns duathlon, aquabike and swim-run (their keys start with "tri", so an older
--    app shows them like a triathlon), and "70.3 Triathlon" becomes "Half Distance Triathlon".
-- 2. passport_badge_result_type_label: the same names on badges.
-- 3. saker_medal_label_for_meters: a triathlon someone added says SPRINT, OLYMPIC, HALF or FULL,
--    not its total miles.
--
-- Additive. No table, policy or grant changes. Must be live BEFORE the triathlon catalog is loaded.
BEGIN;
SET LOCAL lock_timeout = '10s';

INSERT INTO public.sport_types (key, display_name, category, metrics_type, default_svg_asset, is_active)
VALUES
  ('triathlon', 'Triathlon', 'Triathlon', 'multisport', 'assets/passport/multisport.svg', true),
  ('tri_sprint', 'Sprint Triathlon', 'Triathlon', 'multisport', 'assets/passport/multisport.svg', true),
  ('tri_olympic', 'Olympic Triathlon', 'Triathlon', 'multisport', 'assets/passport/multisport.svg', true),
  ('tri_70_3', 'Half Distance Triathlon', 'Triathlon', 'multisport', 'assets/passport/multisport.svg', true),
  ('tri_full_distance', 'Full Distance Triathlon', 'Triathlon', 'multisport', 'assets/passport/multisport.svg', true),
  ('tri_duathlon', 'Duathlon', 'Triathlon', 'multisport', 'assets/passport/multisport.svg', true),
  ('tri_aquabike', 'Aquabike', 'Triathlon', 'multisport', 'assets/passport/multisport.svg', true),
  ('tri_swimrun', 'Swim-Run', 'Triathlon', 'multisport', 'assets/passport/multisport.svg', true)
ON CONFLICT (key) DO UPDATE
  SET display_name = EXCLUDED.display_name, updated_at = now()
  WHERE public.sport_types.key = 'tri_70_3';

CREATE OR REPLACE FUNCTION public.passport_badge_result_type_label(
  p_sport_key text, p_distance_category text DEFAULT NULL::text, p_display_name text DEFAULT NULL::text)
RETURNS text LANGUAGE sql IMMUTABLE
SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $$
  SELECT COALESCE(
    public.passport_normalize_badge_result_type_label(p_distance_category),
    public.passport_normalize_badge_result_type_label(p_display_name),
    CASE NULLIF(btrim(COALESCE(p_sport_key, '')), '')
      WHEN 'run_5k' THEN '5K'
      WHEN 'run_10k' THEN '10K'
      WHEN 'run_half' THEN 'Half Marathon'
      WHEN 'run_marathon' THEN 'Marathon'
      WHEN 'run_ultra' THEN 'Ultra'
      WHEN 'cycle_road' THEN 'Road Cycling'
      WHEN 'cycle_gravel' THEN 'Gravel Cycling'
      WHEN 'cycle_mtb' THEN 'Mountain Biking'
      WHEN 'cycle_century' THEN 'Century Ride'
      WHEN 'swim_pool' THEN 'Pool Swim'
      WHEN 'swim_open_water' THEN 'Open Water Swim'
      WHEN 'triathlon' THEN 'Triathlon'
      WHEN 'tri_sprint' THEN 'Sprint Triathlon'
      WHEN 'tri_olympic' THEN 'Olympic Triathlon'
      WHEN 'tri_70_3' THEN 'Half Distance Triathlon'
      WHEN 'tri_full_distance' THEN 'Full Distance Triathlon'
      WHEN 'tri_duathlon' THEN 'Duathlon'
      WHEN 'tri_aquabike' THEN 'Aquabike'
      WHEN 'tri_swimrun' THEN 'Swim-Run'
      WHEN 'ocr_sprint' THEN 'OCR Sprint'
      WHEN 'ocr_super' THEN 'OCR Super'
      WHEN 'ocr_beast' THEN 'OCR Beast'
      WHEN 'ocr_ultra' THEN 'OCR Ultra'
      WHEN 'hyrox_open' THEN 'HYROX'
      WHEN 'hyrox_pro' THEN 'HYROX'
      WHEN 'powerlifting_meet' THEN 'Powerlifting'
      ELSE NULL
    END
  )
$$;

DO $patch$
DECLARE
  v_def text := replace(pg_get_functiondef('private.saker_medal_label_for_meters(numeric,text)'::regprocedure), chr(13), '');
  v_new text;
BEGIN
  v_new := replace(v_def,
    E'BEGIN\n  IF p_meters IS NULL OR p_meters <= 0 THEN\n',
    E'BEGIN\n  -- Several sports in one race: the format, never the total miles.\n'
    || E'  IF v_key LIKE ''tri%'' THEN\n'
    || E'    RETURN CASE v_key\n'
    || E'      WHEN ''tri_sprint'' THEN ''SPRINT''\n'
    || E'      WHEN ''tri_olympic'' THEN ''OLYMPIC''\n'
    || E'      WHEN ''tri_70_3'' THEN ''HALF''\n'
    || E'      WHEN ''tri_full_distance'' THEN ''FULL''\n'
    || E'      WHEN ''tri_duathlon'' THEN ''DU''\n'
    || E'      WHEN ''tri_aquabike'' THEN ''AQUABIKE''\n'
    || E'      WHEN ''tri_swimrun'' THEN ''SWIM RUN''\n'
    || E'      ELSE ''TRI'' END;\n'
    || E'  END IF;\n'
    || E'  IF v_key LIKE ''hyrox%'' THEN RETURN ''FITNESS RACE''; END IF;\n'
    || E'  IF v_key = ''powerlifting_meet'' THEN RETURN ''POWERLIFTING''; END IF;\n'
    || E'  IF p_meters IS NULL OR p_meters <= 0 THEN\n');
  IF v_new = v_def THEN
    RAISE EXCEPTION 'triathlon sports: saker_medal_label_for_meters is not the expected version';
  END IF;
  EXECUTE v_new;
END;
$patch$;

NOTIFY pgrst, 'reload schema';
COMMIT;
