-- Forward only. Changes proposed by an AI assistant keep the limits Saker's
-- own screens keep (lib/services/nutrition_safety.dart), and a program step
-- may send null for a target it does not use.
--
-- Pregnancy is known on the phone only, so the app checks that itself.
BEGIN;

-- Refuses a payload outside the athlete's limits. The message never says why:
-- that would tell the assistant an age.
CREATE FUNCTION private.saker_change_check_safe_limits(p_user uuid,p_payload jsonb)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE minor boolean; male boolean; lowest integer; longest integer;
BEGIN
  SELECT coalesce(p.date_of_birth>(now()-interval '18 years')::date,false),p.sex IS NOT DISTINCT FROM 'male'
    INTO minor,male FROM public.user_profiles p WHERE p.id=p_user;
  minor:=coalesce(minor,false); male:=coalesce(male,false);
  lowest:=CASE WHEN minor AND male THEN 1800 WHEN minor THEN 1600 WHEN male THEN 1500 ELSE 1200 END;
  longest:=CASE WHEN minor THEN 12 ELSE 72 END;
  IF minor AND p_payload->>'goal_direction'='cut' THEN
    RAISE EXCEPTION 'Saker does not offer this athlete a calorie cut.' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM unnest(ARRAY['targets','nutrition_targets']) key,
      jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload->key)='array' THEN p_payload->key ELSE '[]' END) target
    WHERE jsonb_typeof(target->'calorie_target')='number' AND (target->>'calorie_target')::numeric<lowest) THEN
    RAISE EXCEPTION 'Saker does not set daily calories under % for this athlete.',lowest USING ERRCODE='22023'; END IF;
  IF jsonb_typeof(p_payload->'goal_hours')='number' AND (p_payload->>'goal_hours')::numeric>longest THEN
    RAISE EXCEPTION 'Saker does not offer this athlete a fast longer than % hours.',longest USING ERRCODE='22023'; END IF;
END; $function$;

-- The released adapters stay as they are, behind the check.
ALTER FUNCTION private.saker_change_nutrition(uuid,jsonb) RENAME TO saker_change_nutrition_checked;
CREATE FUNCTION private.saker_change_nutrition(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  PERFORM private.saker_change_check_safe_limits(p_user,p_change->'payload');
  RETURN private.saker_change_nutrition_checked(p_user,p_change);
END; $function$;

ALTER FUNCTION private.saker_change_program_create(uuid,jsonb) RENAME TO saker_change_program_create_checked;
CREATE FUNCTION private.saker_change_program_create(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  PERFORM private.saker_change_check_safe_limits(p_user,p_change->'payload');
  RETURN private.saker_change_program_create_checked(p_user,p_change);
END; $function$;

-- "hr_zone": null became a heart rate target with no zone and lost the step's
-- description. Null now means not given, in every step and repeat.
ALTER FUNCTION private.saker_change_program_session(uuid,uuid,jsonb,text) RENAME TO saker_change_program_session_checked;
CREATE FUNCTION private.saker_change_program_session(p_user uuid,p_identity uuid,p_session jsonb,p_phase text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $function$
  SELECT private.saker_change_program_session_checked(p_user,p_identity,
    CASE WHEN jsonb_typeof(p_session->'steps')='array'
      THEN p_session||jsonb_build_object('steps',jsonb_strip_nulls(p_session->'steps')) ELSE p_session END,p_phase);
$function$;

REVOKE ALL ON FUNCTION private.saker_change_check_safe_limits(uuid,jsonb),
  private.saker_change_nutrition(uuid,jsonb),private.saker_change_program_create(uuid,jsonb),
  private.saker_change_program_session(uuid,uuid,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;

COMMIT;
