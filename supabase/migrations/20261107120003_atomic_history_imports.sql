-- Historical nutrition import has its own typed, owner-bound transaction. It
-- reuses nutrition ownership/canonical capture triggers and never edits fasting.
BEGIN;
CREATE TABLE private.history_nutrition_import_receipts(
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  row_digest bytea NOT NULL CHECK(octet_length(row_digest)=32),
  occurrence integer NOT NULL CHECK(occurrence BETWEEN 1 AND 1000000),
  food_log_id bigint REFERENCES public.food_logs(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,row_digest,occurrence)
);
ALTER TABLE private.history_nutrition_import_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.history_nutrition_import_receipts FROM PUBLIC,anon,authenticated,service_role,saker_semantic;

CREATE FUNCTION public.import_macrofactor_logs(p_expected_user_id uuid,p_rows jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller(); row jsonb; normalized jsonb; digest bytea; v_occurrence integer;
  rules jsonb:='{"log_date":"date","meal_name":"string","food_name":"string","calories":"number","protein_g":"number","carbs_g":"number","fat_g":"number","serving_size_g":"number?","quantity":"number","quantity_unit":"string","_occurrence":"integer","log_source":"string"}';
  zone text; day date; stamp timestamptz; inserted integer:=0; duplicates integer:=0; food_id bigint;
BEGIN
  IF caller IS DISTINCT FROM p_expected_user_id OR auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN
    RAISE EXCEPTION 'The import account changed.' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 500
    OR octet_length(p_rows::text)>524288 THEN RAISE EXCEPTION 'Reduce the import batch.' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_sync_lock_account(caller);
  -- Accepted P9A order: account, legacy relation barriers, then owner stream.
  LOCK TABLE public.custom_foods,public.recipes,public.nutrition_goal_plans,
    public.nutrition_goal_preferences,public.food_logs,public.fasting_sessions,
    public.library_favorites,public.recipe_ingredients,public.nutrition_goal_targets,
    public.nutrition_checkins,public.tdee_excluded_days IN SHARE ROW EXCLUSIVE MODE;
  INSERT INTO private.sync_streams(user_id,domain) VALUES(caller,'nutrition') ON CONFLICT DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id=caller AND domain='nutrition' FOR UPDATE;
  SELECT coalesce(nullif(timezone,''),'UTC') INTO zone FROM public.user_profiles WHERE id=caller;
  zone:=coalesce(zone,'UTC');
  IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone) THEN
    RAISE EXCEPTION 'Update the account timezone before importing.' USING ERRCODE='22023'; END IF;
  FOR row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    PERFORM private.saker_nutrition_fields(row,rules,ARRAY(SELECT jsonb_object_keys(rules-'log_source')));
    day:=(row->>'log_date')::date; v_occurrence:=(row->>'_occurrence')::integer;
    IF day<'1900-01-01'::date OR day>(clock_timestamp() AT TIME ZONE zone)::date
      OR length(btrim(row->>'food_name')) NOT BETWEEN 1 AND 200
      OR length(btrim(row->>'meal_name'))>200 OR length(btrim(row->>'quantity_unit')) NOT BETWEEN 1 AND 100
      OR v_occurrence NOT BETWEEN 1 AND 1000000 OR (row->>'quantity')::float8<>1
      OR row->>'serving_size_g' IS NOT NULL
      OR (row ? 'log_source' AND row->>'log_source' NOT IN ('macrofactor','macrofactor_import'))
      OR EXISTS(SELECT 1 FROM unnest(ARRAY['calories','protein_g','carbs_g','fat_g']) metric
        WHERE (row->>metric)::numeric NOT BETWEEN 0 AND 1000000) THEN
      RAISE EXCEPTION 'Invalid historical nutrition row.' USING ERRCODE='22023'; END IF;
    normalized:=jsonb_build_object('log_date',day::text,'meal_name',btrim(row->>'meal_name'),
      'food_name',btrim(row->>'food_name'),'calories',(row->>'calories')::float8,
      'protein_g',(row->>'protein_g')::float8,'carbs_g',(row->>'carbs_g')::float8,'fat_g',(row->>'fat_g')::float8,
      'quantity',1,'quantity_unit',btrim(row->>'quantity_unit'),'serving_size_g',NULL);
    digest:=extensions.digest(convert_to(normalized::text,'UTF8'),'sha256');
    INSERT INTO private.history_nutrition_import_receipts(user_id,row_digest,occurrence)
      VALUES(caller,digest,v_occurrence) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN duplicates:=duplicates+1; CONTINUE; END IF;
    -- File has a civil date, not an instant. Noon in the owner's timezone avoids
    -- invented UTC-day boundaries. Distinct repeated entries retain distinct IDs.
    stamp:=(day+time '12:00') AT TIME ZONE zone;
    SELECT stamp+count(*)*interval '1 microsecond' INTO stamp FROM public.food_logs
      WHERE user_id=caller AND log_source='macrofactor_import' AND logged_at>=stamp AND logged_at<stamp+interval '1 second';
    INSERT INTO public.food_logs(user_id,food_name,calories,protein_g,carbs_g,fat_g,
      serving_size_g,quantity,quantity_unit,log_source,logged_at,serving_description)
    VALUES(caller,normalized->>'food_name',(normalized->>'calories')::float8,
      (normalized->>'protein_g')::float8,(normalized->>'carbs_g')::float8,(normalized->>'fat_g')::float8,
      NULL,1,normalized->>'quantity_unit','macrofactor_import',stamp,normalized->>'meal_name') RETURNING id INTO food_id;
    UPDATE private.history_nutrition_import_receipts SET food_log_id=food_id WHERE user_id=caller AND row_digest=digest AND occurrence=v_occurrence;
    inserted:=inserted+1;
  END LOOP;
  RETURN jsonb_build_object('inserted',inserted,'duplicates',duplicates);
END; $function$;
REVOKE ALL ON FUNCTION public.import_macrofactor_logs(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
GRANT EXECUTE ON FUNCTION public.import_macrofactor_logs(uuid,jsonb) TO authenticated;
COMMENT ON TABLE private.history_nutrition_import_receipts IS 'Owner/content/occurrence idempotency receipts; retained after a deleted meal to prevent replay resurrection, removed with the account.';
NOTIFY pgrst,'reload schema';
COMMIT;
