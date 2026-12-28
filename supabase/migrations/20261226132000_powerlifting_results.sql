-- Past powerlifting meets, and a person's own result at one.
--
-- * The race catalog takes meets and indoor fitness races (sport 'strength' and 'fitness').
-- * link_official_result: the powerlifting-results function (service role) reads one lifter's row
--   from the OpenPowerlifting project and links it to a passport entry of the person who asked.
--   The lifts on the entry become the published ones and the entry counts as verified with
--   proof_source 'official_results' for as long as they stay unchanged.
-- * One lifter's result at a meet belongs to one account. Nobody else's result is stored: the
--   private table holds a hash of the meet and name, the lifts and whose entry it is.
-- * unlink_official_result: the person takes the link off again; deleting the entry does too.
--
-- Additive. Needs 20261226131000.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.race_catalog_distances DROP CONSTRAINT race_catalog_distances_sport_check;
ALTER TABLE public.race_catalog_distances ADD CONSTRAINT race_catalog_distances_sport_check
  CHECK (sport IN ('running', 'walking', 'cycling', 'multisport', 'fitness', 'strength'));

CREATE TABLE private.passport_official_results (
  participation_id  uuid PRIMARY KEY
    REFERENCES public.user_event_participations (id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  event_instance_id uuid NOT NULL,
  race_id           text NOT NULL,
  lifter_key        text NOT NULL UNIQUE CHECK (lifter_key ~ '^[0-9a-f]{64}$'),
  squat_kg          numeric NOT NULL CHECK (squat_kg BETWEEN 0 AND 1000),
  bench_kg          numeric NOT NULL CHECK (bench_kg BETWEEN 0 AND 1000),
  deadlift_kg       numeric NOT NULL CHECK (deadlift_kg BETWEEN 0 AND 1000),
  total_kg          numeric NOT NULL CHECK (total_kg > 0 AND total_kg <= 2500),
  linked_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX passport_official_results_user_idx ON private.passport_official_results (user_id);
ALTER TABLE private.passport_official_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.passport_official_results FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.passport_official_results IS
  'Published meet results people linked to their own passport entries. lifter_key is a SHA-256 of the meet and the lifter''s name.';

-- Runs after prepare_user_event_participation (triggers of one kind run in name order), which has
-- already put back whatever a client wrote into the verification columns.
CREATE FUNCTION private.saker_passport_official_result()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_link private.passport_official_results%ROWTYPE;
BEGIN
  -- Only the check below may say so.
  IF NEW.proof_source = 'official_results' AND NEW.verification_status <> 'rejected' THEN
    NEW.proof_source := NULL;
    NEW.proof_ref := NULL;
  END IF;
  -- A new entry has no link yet. This also runs before row security, and for an insert that is then
  -- skipped as a duplicate, so an insert must never touch the link of the entry with that id.
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO v_link FROM private.passport_official_results AS r WHERE r.participation_id = NEW.id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF NEW.deleted_at IS NOT NULL THEN
    DELETE FROM private.passport_official_results AS r WHERE r.participation_id = NEW.id;
    RETURN NEW;
  END IF;
  IF NEW.verification_status <> 'rejected'
     AND NEW.user_id = v_link.user_id
     AND NEW.event_instance_id = v_link.event_instance_id
     AND NEW.metrics_type = 'powerlifting'
     AND abs((NEW.metrics_payload ->> 'squatKg')::numeric - v_link.squat_kg) < 0.3
     AND abs((NEW.metrics_payload ->> 'benchKg')::numeric - v_link.bench_kg) < 0.3
     AND abs((NEW.metrics_payload ->> 'deadliftKg')::numeric - v_link.deadlift_kg) < 0.3
     AND abs((NEW.metrics_payload ->> 'totalKg')::numeric - v_link.total_kg) < 0.3 THEN
    -- A form in pounds sends the same lift back a little off: keep the published number.
    NEW.metrics_payload := NEW.metrics_payload || jsonb_build_object(
      'squatKg', v_link.squat_kg, 'benchKg', v_link.bench_kg,
      'deadliftKg', v_link.deadlift_kg, 'totalKg', v_link.total_kg);
    NEW.verification_status := 'verified';
    NEW.proof_source := 'official_results';
    NEW.proof_ref := v_link.race_id;
    NEW.verified_at := v_link.linked_at;
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_passport_official_result() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER prepare_z_official_result BEFORE INSERT OR UPDATE ON public.user_event_participations
  FOR EACH ROW EXECUTE FUNCTION private.saker_passport_official_result();

CREATE FUNCTION public.link_official_result(
  p_user_id uuid,
  p_participation_id uuid,
  p_race_id text,
  p_lifter_key text,
  p_squat_kg numeric,
  p_bench_kg numeric,
  p_deadlift_kg numeric,
  p_total_kg numeric
)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_event uuid;
BEGIN
  -- The entry must be the person's own, live, and of this very meet.
  SELECT p.event_instance_id INTO v_event
    FROM public.user_event_participations AS p
    JOIN public.event_instances AS e ON e.id = p.event_instance_id
    JOIN public.race_catalog AS c ON c.id = p_race_id AND c.source = 'openpowerlifting'
   WHERE p.id = p_participation_id
     AND p.user_id = p_user_id
     AND p.deleted_at IS NULL
     AND p.verification_status <> 'rejected'
     AND p.metrics_type = 'powerlifting'
     AND p.metadata_payload -> 'collectible' ->> 'catalog_race_id' = c.id
     AND e.date = c.date
     -- The app names it "<meet> – Powerlifting" and reuses a near-identical event of that day.
     AND (starts_with(e.name, c.name) OR public.similarity(e.name, c.name || ' – Powerlifting') > 0.6)
   FOR UPDATE OF p;
  IF NOT FOUND THEN
    RETURN 'wrong_entry';
  END IF;

  BEGIN
    INSERT INTO private.passport_official_results AS r
      (participation_id, user_id, event_instance_id, race_id, lifter_key,
       squat_kg, bench_kg, deadlift_kg, total_kg)
    VALUES (p_participation_id, p_user_id, v_event, p_race_id, p_lifter_key,
            p_squat_kg, p_bench_kg, p_deadlift_kg, p_total_kg)
    ON CONFLICT (participation_id) DO UPDATE
      SET event_instance_id = EXCLUDED.event_instance_id, race_id = EXCLUDED.race_id,
          lifter_key = EXCLUDED.lifter_key, squat_kg = EXCLUDED.squat_kg,
          bench_kg = EXCLUDED.bench_kg, deadlift_kg = EXCLUDED.deadlift_kg,
          total_kg = EXCLUDED.total_kg, linked_at = now();
  EXCEPTION WHEN unique_violation THEN
    -- This lifter's result is on another entry already.
    RETURN 'taken';
  END;

  UPDATE public.user_event_participations AS p
     SET metrics_payload = p.metrics_payload || jsonb_build_object(
           'squatKg', p_squat_kg, 'benchKg', p_bench_kg,
           'deadliftKg', p_deadlift_kg, 'totalKg', p_total_kg)
   WHERE p.id = p_participation_id;
  RETURN 'linked';
END;
$function$;
REVOKE ALL ON FUNCTION public.link_official_result(uuid, uuid, text, text, numeric, numeric, numeric, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_official_result(uuid, uuid, text, text, numeric, numeric, numeric, numeric)
  TO service_role;

CREATE FUNCTION public.unlink_official_result(p_participation_id uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  DELETE FROM private.passport_official_results AS r
   WHERE r.participation_id = p_participation_id AND r.user_id = auth.uid();
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  -- The entry keeps its lifts; saving it again takes the verified mark off.
  UPDATE public.user_event_participations AS p SET proof_source = NULL, proof_ref = NULL
   WHERE p.id = p_participation_id AND p.user_id = auth.uid();
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.unlink_official_result(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unlink_official_result(uuid) TO authenticated;

COMMIT;
