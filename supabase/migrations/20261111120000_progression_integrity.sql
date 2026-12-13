-- Forward only: progression integrity groundwork (PROG-01).
--
-- docs/PROGRESSION_SYSTEM.md section "Integrity groundwork". Nothing here
-- awards XP; it makes the inputs the XP engine will read harder to forge.
--
-- (a) Event Passport verification is re-derived on the server.
--     user_event_participation_prepare no longer trusts the client-written
--     metadata_payload.distance_source. An entry reaches 'verified' only when
--     private.passport_activity_match() agrees: the linked health activity is
--     owned by the entrant, carries device evidence (not manual, not a manual
--     Health Connect entry, not edited), started within one day of the event
--     date, covers the event's reference distance within tolerance, and is
--     not already backing another live verified entry. Existing stored
--     statuses are NOT rewritten; private.passport_verification_drift()
--     reports how many rows would change if re-saved.
-- (b) Health Connect provenance. Two additive, nullable columns on
--     public.health_activities (origin_package, recording_method) are derived
--     by trigger from summary.provenance (written by app builds from this
--     change on) or summary.native_activity (written by native-identity
--     imports). The canonical Performance view classifies a manual-entry
--     Health Connect row as evidence 'manual'. Older clients send neither key
--     and keep the previous 'device' classification.
-- (c) In-app live-logged workouts: the app now sends external_source='saker'
--     for sessions recorded live in Saker. The canonical view already maps
--     'saker' to 'saker_recorded' (baseline), so no view change is needed and
--     an older database keeps classifying it correctly. The two workouts
--     unique indexes key on (user_id, external_source, external_id|
--     external_fingerprint) with external_id/fingerprint NULL for in-app
--     workouts, so the new value cannot collide.
-- (d) public.get_personal_records() gains cardio_records.<type>.
--     total_distance_year_m (distance in the current calendar year in the
--     athlete's profile time zone), which the Yearly Miles badge reads. The
--     body moves to private.personal_records_for(uuid) so the server badge
--     evaluator reads exactly what the app reads.
BEGIN;
-- Fail fast instead of queueing every client read/write behind a lock wait
-- on the hot tables this migration alters or attaches triggers to.
SET LOCAL lock_timeout = '10s';

DO $preflight$
BEGIN
  IF to_regclass('private.performance_activity_canonical') IS NULL
     OR to_regclass('public.health_activities') IS NULL
     OR to_regclass('public.user_event_participations') IS NULL
     OR to_regprocedure('public.user_event_participation_prepare()') IS NULL
     OR to_regprocedure('public.get_personal_records()') IS NULL
     OR to_regprocedure('public._can_use_event_instance(uuid,uuid)') IS NULL
     OR to_regprocedure('public._assert_owned_activity(bigint,uuid)') IS NULL
     OR to_regprocedure('public._assert_owned_workout(bigint,uuid)') IS NULL
     OR to_regprocedure('public.build_exercise_display_name(text,text)') IS NULL
  THEN
    RAISE EXCEPTION 'progression integrity requires the released baseline objects';
  END IF;
END
$preflight$;

-- ---------------------------------------------------------------------------
-- (b) Health Connect provenance
-- ---------------------------------------------------------------------------
ALTER TABLE public.health_activities
  ADD COLUMN IF NOT EXISTS origin_package text,
  ADD COLUMN IF NOT EXISTS recording_method text;

ALTER TABLE public.health_activities
  ADD CONSTRAINT health_activities_origin_package_length_check
    CHECK (origin_package IS NULL OR char_length(origin_package) <= 255),
  ADD CONSTRAINT health_activities_recording_method_check
    CHECK (recording_method IS NULL
           OR recording_method IN ('manual', 'automatic', 'active', 'unknown'));

COMMENT ON COLUMN public.health_activities.origin_package IS
  'Health Connect data origin (app package) that wrote the record. Derived by '
  'trigger from summary.provenance.origin_package or '
  'summary.native_activity.source_id. NULL for older imports.';
COMMENT ON COLUMN public.health_activities.recording_method IS
  'Health Connect recording method: manual, automatic, active or unknown. '
  'Derived by trigger from summary.provenance.recording_method or '
  'summary.native_activity.recording_method. manual classifies the row as '
  'manual evidence in private.performance_activity_canonical.';

CREATE FUNCTION private.health_activity_recording_method(
  p_column text,
  p_summary jsonb
)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN v.method IS NULL THEN NULL
    WHEN v.method IN ('manual', 'automatic', 'active', 'unknown') THEN v.method
    ELSE 'unknown'
  END
  FROM (
    SELECT pg_catalog.lower(pg_catalog.btrim(coalesce(
      nullif(p_column, ''),
      p_summary #>> '{provenance,recording_method}',
      p_summary #>> '{native_activity,recording_method}'
    ))) AS method
  ) AS v;
$function$;

REVOKE ALL ON FUNCTION private.health_activity_recording_method(text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.health_activity_recording_method(text, jsonb)
  TO service_role;

COMMENT ON FUNCTION private.health_activity_recording_method(text, jsonb) IS
  'Normalised Health Connect recording method from the column or the summary '
  'provenance keys. Used by the canonical Performance view.';

CREATE FUNCTION private.health_activity_provenance_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_summary jsonb;
  v_origin text;
BEGIN
  -- A Health Connect re-sync sends only the importer keys (provenance,
  -- native_activity) when it has no heart rate to add. Replacing the stored
  -- summary with them would erase what other writers stored there (heart
  -- rate, splits, ...), which build 38 and older never did because they sent
  -- no summary on that path. So such an update is merged onto the stored
  -- summary (incoming keys win); every other update replaces it, as before.
  IF TG_OP = 'UPDATE'
     AND pg_catalog.jsonb_typeof(NEW.summary) = 'object'
     AND NEW.summary <> '{}'::jsonb
     AND NOT EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_object_keys(NEW.summary) AS k(key)
        WHERE k.key NOT IN ('provenance', 'native_activity'))
     AND pg_catalog.jsonb_typeof(OLD.summary) = 'object'
  THEN
    NEW.summary := OLD.summary || NEW.summary;
  END IF;

  v_summary := coalesce(NEW.summary, '{}'::jsonb);
  -- The columns mirror the summary so they cannot disagree with what the
  -- summary says; a client cannot set them independently.
  v_origin := nullif(pg_catalog.btrim(coalesce(
    v_summary #>> '{provenance,origin_package}',
    v_summary #>> '{native_activity,source_id}',
    ''
  )), '');
  NEW.origin_package := pg_catalog.left(v_origin, 255);
  NEW.recording_method := private.health_activity_recording_method(
    NULL, v_summary
  );
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.health_activity_provenance_trigger()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER health_activities_provenance
BEFORE INSERT OR UPDATE OF summary, origin_package, recording_method
ON public.health_activities
FOR EACH ROW
EXECUTE FUNCTION private.health_activity_provenance_trigger();

-- Canonical view: identical to the baseline definition except that a manual
-- Health Connect entry is manual evidence (rank 1).
CREATE OR REPLACE VIEW "private"."performance_activity_canonical" WITH ("security_invoker"='false') AS
 WITH "strength_sets" AS (
         SELECT "we"."workout_id",
            "count"(*) FILTER (WHERE "es"."is_completed") AS "completed_sets",
            COALESCE("sum"((GREATEST(COALESCE(("private"."performance_json_numeric"("to_jsonb"("es".*), 'effective_total_resistance_kg'::"text"))::double precision, "es"."weight_kg", (0)::double precision), (0)::double precision) * (GREATEST(COALESCE("es"."reps", 0), 0))::double precision)) FILTER (WHERE "es"."is_completed"), (0)::double precision) AS "strength_volume_kg"
           FROM ("public"."workout_exercises" "we"
             JOIN "public"."exercise_sets" "es" ON (("es"."workout_exercise_id" = "we"."id")))
          GROUP BY "we"."workout_id"
        ), "candidates" AS (
         SELECT "a"."user_id",
            'official_arena'::"text" AS "source_type",
            "a"."source_id",
            "a"."occurred_at",
            "a"."modality",
            "a"."duration_seconds",
            "a"."distance_meters",
            "a"."avg_hr",
            "a"."max_hr",
            "a"."strength_volume_kg",
            "a"."completed_sets",
            "a"."evidence_class",
            "a"."source_rank",
            "a"."duplicate_key"
           FROM "private"."performance_arena_results_source" "a"
        UNION ALL
         SELECT "h"."user_id",
            'health_activity'::"text",
            ("h"."id")::"text" AS "id",
            "h"."start_time",
                CASE
                    WHEN ("lower"(COALESCE("h"."activity_type", "h"."name", ''::"text")) ~~ '%run%'::"text") THEN 'run'::"text"
                    WHEN ("lower"(COALESCE("h"."activity_type", "h"."name", ''::"text")) ~~ '%walk%'::"text") THEN 'walk'::"text"
                    WHEN ("lower"(COALESCE("h"."activity_type", "h"."name", ''::"text")) ~~ '%bike%'::"text") THEN 'bike'::"text"
                    WHEN ("lower"(COALESCE("h"."activity_type", "h"."name", ''::"text")) ~~ '%strength%'::"text") THEN 'strength'::"text"
                    ELSE 'other'::"text"
                END AS "case",
            GREATEST(COALESCE("h"."duration_seconds", 0), 0) AS "greatest",
            (GREATEST(COALESCE("h"."distance_m", (0)::double precision), (0)::double precision))::numeric AS "greatest",
            ("h"."avg_hr")::numeric AS "avg_hr",
            ("h"."max_hr")::numeric AS "max_hr",
            (0)::numeric AS "numeric",
            0,
                CASE
                    WHEN (COALESCE("h"."manual_overrides", '{}'::"jsonb") <> '{}'::"jsonb") THEN 'edited'::"text"
                    WHEN ("lower"(COALESCE("h"."source", 'manual'::"text")) = ANY (ARRAY['manual'::"text", 'user'::"text"])) THEN 'manual'::"text"
                    WHEN ("private"."health_activity_recording_method"("h"."recording_method", "h"."summary") = 'manual'::"text") THEN 'manual'::"text"
                    ELSE 'device'::"text"
                END AS "case",
                CASE
                    WHEN ("lower"(COALESCE("h"."source", 'manual'::"text")) = ANY (ARRAY['manual'::"text", 'user'::"text"])) THEN 1
                    WHEN ("private"."health_activity_recording_method"("h"."recording_method", "h"."summary") = 'manual'::"text") THEN 1
                    WHEN (COALESCE("h"."manual_overrides", '{}'::"jsonb") <> '{}'::"jsonb") THEN 2
                    ELSE 4
                END AS "case",
            COALESCE(NULLIF("h"."fit_file_hash", ''::"text"), "concat_ws"(':'::"text", ("h"."user_id")::"text", ("date_trunc"('minute'::"text", "h"."start_time"))::"text", ("round"(COALESCE("h"."distance_m", (0)::double precision)))::"text", (COALESCE("h"."duration_seconds", 0))::"text")) AS "coalesce"
           FROM "public"."health_activities" "h"
        UNION ALL
         SELECT "w"."user_id",
            'logged_workout'::"text",
            ("w"."id")::"text" AS "id",
            "w"."logged_at",
            'strength'::"text",
            GREATEST(COALESCE("w"."duration_seconds", 0), 0) AS "greatest",
            (0)::numeric AS "numeric",
            ("w"."average_hr")::numeric AS "average_hr",
            ("w"."max_hr")::numeric AS "max_hr",
            COALESCE("ss"."strength_volume_kg", (0)::double precision) AS "coalesce",
            (COALESCE("ss"."completed_sets", (0)::bigint))::integer AS "coalesce",
                CASE
                    WHEN ("lower"(COALESCE("w"."external_source", 'manual'::"text")) = ANY (ARRAY['manual'::"text", 'user'::"text"])) THEN 'manual'::"text"
                    WHEN ("lower"(COALESCE("w"."external_source", ''::"text")) = ANY (ARRAY['saker'::"text", 'saker_recorded'::"text"])) THEN 'saker_recorded'::"text"
                    ELSE 'device'::"text"
                END AS "case",
                CASE
                    WHEN ("lower"(COALESCE("w"."external_source", 'manual'::"text")) = ANY (ARRAY['manual'::"text", 'user'::"text"])) THEN 1
                    WHEN ("lower"(COALESCE("w"."external_source", ''::"text")) = ANY (ARRAY['saker'::"text", 'saker_recorded'::"text"])) THEN 3
                    ELSE 4
                END AS "case",
            COALESCE(NULLIF("w"."external_fingerprint", ''::"text"), "concat_ws"(':'::"text", ("w"."user_id")::"text", ("date_trunc"('minute'::"text", "w"."logged_at"))::"text", (COALESCE("w"."duration_seconds", 0))::"text", ("round"(COALESCE("ss"."strength_volume_kg", (0)::double precision)))::"text")) AS "coalesce"
           FROM ("public"."workouts" "w"
             LEFT JOIN "strength_sets" "ss" ON (("ss"."workout_id" = "w"."id")))
          WHERE ("w"."completion_status" = ANY (ARRAY['completed_pending_metrics'::"text", 'finalized'::"text"]))
        UNION ALL
         SELECT "ws"."user_id",
            'saker_workout'::"text",
            "ws"."source_id",
            "ws"."occurred_at",
            "ws"."modality",
            "ws"."duration_seconds",
            "ws"."distance_meters",
            "ws"."avg_hr",
            "ws"."max_hr",
            "ws"."strength_volume_kg",
            "ws"."completed_sets",
            "ws"."evidence_class",
            "ws"."source_rank",
            "ws"."duplicate_key"
           FROM "private"."performance_saker_sessions_source" "ws"
        UNION ALL
         SELECT "s"."user_id",
            'arena_summary'::"text",
            ("s"."id")::"text" AS "id",
            COALESCE("s"."ended_at", "s"."started_at") AS "coalesce",
                CASE
                    WHEN ("lower"(COALESCE("s"."activity_type", ''::"text")) ~~ '%run%'::"text") THEN 'run'::"text"
                    WHEN ("lower"(COALESCE("s"."activity_type", ''::"text")) ~~ '%walk%'::"text") THEN 'walk'::"text"
                    WHEN ("lower"(COALESCE("s"."activity_type", ''::"text")) ~~ '%bike%'::"text") THEN 'bike'::"text"
                    ELSE 'hybrid'::"text"
                END AS "case",
            GREATEST(COALESCE("s"."duration_seconds", 0), 0) AS "greatest",
            (GREATEST(COALESCE("s"."distance_meters", (0)::double precision), (0)::double precision))::numeric AS "greatest",
            ("s"."avg_hr_bpm")::numeric AS "avg_hr_bpm",
            NULL::numeric AS "numeric",
            (0)::numeric AS "numeric",
            0,
                CASE
                    WHEN ("s"."edited_at" IS NULL) THEN 'saker_recorded'::"text"
                    ELSE 'edited'::"text"
                END AS "case",
                CASE
                    WHEN ("s"."edited_at" IS NULL) THEN 3
                    ELSE 2
                END AS "case",
            "concat_ws"(':'::"text", ("s"."user_id")::"text", ("date_trunc"('minute'::"text", COALESCE("s"."ended_at", "s"."started_at")))::"text", ("round"(COALESCE("s"."distance_meters", (0)::double precision)))::"text", (COALESCE("s"."duration_seconds", 0))::"text") AS "concat_ws"
           FROM "public"."arena_session_summaries" "s"
          WHERE (("s"."user_id" IS NOT NULL) AND ("s"."deleted_at" IS NULL) AND ("s"."hidden_at" IS NULL) AND (NOT "s"."is_test_activity"))
        ), "eligible" AS (
         SELECT "c"."user_id",
            "c"."source_type",
            "c"."source_id",
            "c"."occurred_at",
            "c"."modality",
            "c"."duration_seconds",
            "c"."distance_meters",
            "c"."avg_hr",
            "c"."max_hr",
            "c"."strength_volume_kg",
            "c"."completed_sets",
            "c"."evidence_class",
            "c"."source_rank",
            "c"."duplicate_key"
           FROM "candidates" "c"
          WHERE (("c"."user_id" IS NOT NULL) AND ("c"."occurred_at" IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
                   FROM "public"."activity_performance_exclusions" "x"
                  WHERE (("x"."user_id" = "c"."user_id") AND ("x"."source_type" = "c"."source_type") AND ("x"."source_id" = "c"."source_id") AND ("x"."restored_at" IS NULL))))))
        ), "ranked" AS (
         SELECT "e"."user_id",
            "e"."source_type",
            "e"."source_id",
            "e"."occurred_at",
            "e"."modality",
            "e"."duration_seconds",
            "e"."distance_meters",
            "e"."avg_hr",
            "e"."max_hr",
            "e"."strength_volume_kg",
            "e"."completed_sets",
            "e"."evidence_class",
            "e"."source_rank",
            "e"."duplicate_key",
            "row_number"() OVER (PARTITION BY "e"."user_id", "e"."duplicate_key" ORDER BY "e"."source_rank" DESC, "e"."occurred_at" DESC, "e"."source_id") AS "duplicate_rank"
           FROM "eligible" "e"
        )
 SELECT "user_id",
    "source_type",
    "source_id",
    "occurred_at",
    ("occurred_at")::"date" AS "activity_date",
    "modality",
    "duration_seconds",
    "distance_meters",
    "avg_hr",
    "max_hr",
    "strength_volume_kg",
    "completed_sets",
    "evidence_class",
    "source_rank"
   FROM "ranked"
  WHERE ("duplicate_rank" = 1);

COMMENT ON VIEW private.performance_activity_canonical IS
  'Private precedence-resolved analytics stream. Official > device > '
  'Saker-recorded > edited > manual. Manual Health Connect entries '
  '(recording_method manual) are manual evidence.';

-- ---------------------------------------------------------------------------
-- (a) Event Passport server-side verification
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.passport_activity_match(
  p_user_id uuid,
  p_participation_id uuid,
  p_event_instance_id uuid,
  p_linked_activity_id bigint,
  p_metrics_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_activity record;
  v_event record;
  v_reference numeric;
  v_event_tz text;
  v_activity_day date;
  v_evidence text;
BEGIN
  IF p_user_id IS NULL OR p_linked_activity_id IS NULL
     OR p_event_instance_id IS NULL THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'no_linked_activity');
  END IF;

  SELECT h.id, h.user_id, h.start_time, h.duration_seconds, h.distance_m,
         h.source, h.manual_overrides, h.recording_method, h.summary
    INTO v_activity
    FROM public.health_activities AS h
   WHERE h.id = p_linked_activity_id;

  IF NOT FOUND OR v_activity.user_id IS DISTINCT FROM p_user_id THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'activity_not_owned');
  END IF;

  v_evidence := CASE
    WHEN coalesce(v_activity.manual_overrides, '{}'::jsonb) <> '{}'::jsonb
      THEN 'edited'
    WHEN pg_catalog.lower(coalesce(v_activity.source, 'manual'))
      IN ('manual', 'user') THEN 'manual'
    WHEN private.health_activity_recording_method(
      v_activity.recording_method, v_activity.summary) = 'manual' THEN 'manual'
    ELSE 'device'
  END;
  IF v_evidence <> 'device' THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'evidence_' || v_evidence);
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.activity_performance_exclusions AS x
     WHERE x.user_id = p_user_id
       AND x.source_type = 'health_activity'
       AND x.source_id = p_linked_activity_id::text
       AND x.restored_at IS NULL
  ) THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'activity_excluded');
  END IF;

  SELECT ei.date, ei.timezone_name, ei.canonical_distance_meters
    INTO v_event
    FROM public.event_instances AS ei
   WHERE ei.id = p_event_instance_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'event_missing');
  END IF;

  v_event_tz := CASE
    WHEN v_event.timezone_name IS NOT NULL AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_timezone_names AS z
       WHERE z.name = v_event.timezone_name
    ) THEN v_event.timezone_name
    ELSE 'UTC'
  END;
  v_activity_day := (v_activity.start_time AT TIME ZONE v_event_tz)::date;
  -- One day either side absorbs time zone uncertainty and late-night starts.
  IF v_activity_day NOT BETWEEN v_event.date - 1 AND v_event.date + 1 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'date_outside_window');
  END IF;

  IF coalesce(v_activity.duration_seconds, 0) <= 0 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'missing_duration');
  END IF;

  -- The reference distance comes from the event row. A client-entered result
  -- distance is used only when the event has none, and it is bounded to the
  -- plausible race range.
  v_reference := nullif(v_event.canonical_distance_meters, 0);
  IF v_reference IS NULL
     AND jsonb_typeof(p_metrics_payload -> 'distanceMeters') = 'number' THEN
    v_reference := (p_metrics_payload ->> 'distanceMeters')::numeric;
  END IF;
  IF v_reference IS NULL OR v_reference < 400 OR v_reference > 400000 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'no_reference_distance');
  END IF;

  -- GPS overstates race distance more often than it understates it.
  IF coalesce(v_activity.distance_m, 0) < v_reference * 0.93
     OR coalesce(v_activity.distance_m, 0) > v_reference * 1.20 THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'distance_outside_tolerance');
  END IF;

  -- One activity can back only one live verified entry (first saved wins).
  IF EXISTS (
    SELECT 1
      FROM public.user_event_participations AS other
     WHERE other.user_id = p_user_id
       AND other.linked_activity_id = p_linked_activity_id
       AND other.deleted_at IS NULL
       AND other.verification_status = 'verified'
       AND other.id IS DISTINCT FROM p_participation_id
  ) THEN
    RETURN jsonb_build_object('matched', false, 'reason', 'activity_already_used');
  END IF;

  RETURN jsonb_build_object(
    'matched', true,
    'reason', 'activity_matched',
    'activity_day', v_activity_day,
    'reference_distance_m', v_reference,
    'activity_distance_m', v_activity.distance_m
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.passport_activity_match(uuid, uuid, uuid, bigint, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.passport_activity_match(uuid, uuid, uuid, bigint, jsonb)
  TO service_role;

COMMENT ON FUNCTION private.passport_activity_match(uuid, uuid, uuid, bigint, jsonb) IS
  'Server re-check of an Event Passport activity link: ownership, device '
  'evidence, date window (event date +/- 1 day in the event time zone), '
  'distance tolerance (0.93x to 1.20x of the event distance) and one live '
  'verified entry per activity. Ignores client distance_source.';

-- Same validation as the baseline (as rewritten by DB-02) plus the server-side
-- verification decision. Now SECURITY DEFINER so it can call the private
-- matcher; it still derives user_id from the caller's JWT.
CREATE OR REPLACE FUNCTION public.user_event_participation_prepare()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _resolved_metrics_type TEXT;
  _instance_sport_key TEXT;
  _pin_count INT;
  _tagged_workout_id INT;
  _tagged_activity_id BIGINT;
  _match jsonb;
BEGIN
  NEW.metrics_payload := COALESCE(NEW.metrics_payload, '{}'::JSONB);
  NEW.metadata_payload := COALESCE(NEW.metadata_payload, '{}'::JSONB);
  NEW.tagged_workout_ids := COALESCE(NEW.tagged_workout_ids, '{}'::INT[]);
  NEW.tagged_activity_ids := COALESCE(NEW.tagged_activity_ids, '{}'::BIGINT[]);

  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'user_id cannot be changed';
  END IF;

  IF (auth.jwt() ->> 'role') = 'authenticated' THEN
    NEW.user_id := auth.uid();
  END IF;

  IF NEW.user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required';
  END IF;

  IF NOT public._can_use_event_instance(NEW.user_id, NEW.event_instance_id) THEN
    RAISE EXCEPTION 'Event instance not found or not accessible';
  END IF;

  SELECT ei.sport_key
    INTO _instance_sport_key
    FROM public.event_instances AS ei
   WHERE ei.id = NEW.event_instance_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event instance not found';
  END IF;

  NEW.sport_key := _instance_sport_key;

  SELECT st.metrics_type
    INTO _resolved_metrics_type
    FROM public.sport_types AS st
   WHERE st.key = NEW.sport_key;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown sport_key: %', NEW.sport_key;
  END IF;

  NEW.metrics_type := _resolved_metrics_type;

  IF jsonb_typeof(NEW.metrics_payload) <> 'object' THEN
    RAISE EXCEPTION 'metrics_payload must be a JSON object';
  END IF;

  IF jsonb_typeof(NEW.metadata_payload) <> 'object' THEN
    RAISE EXCEPTION 'metadata_payload must be a JSON object';
  END IF;

  PERFORM public._assert_owned_workout(NEW.linked_workout_id, NEW.user_id);
  PERFORM public._assert_owned_activity(NEW.linked_activity_id, NEW.user_id);

  FOREACH _tagged_workout_id IN ARRAY NEW.tagged_workout_ids LOOP
    PERFORM public._assert_owned_workout(_tagged_workout_id, NEW.user_id);
  END LOOP;

  FOREACH _tagged_activity_id IN ARRAY NEW.tagged_activity_ids LOOP
    PERFORM public._assert_owned_activity(_tagged_activity_id, NEW.user_id);
  END LOOP;

  CASE NEW.metrics_type
    WHEN 'endurance' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'timeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'distanceMeters') <> 'number' THEN
        RAISE EXCEPTION
          'endurance metrics require numeric timeSeconds and distanceMeters';
      END IF;

    WHEN 'multisport' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'totalTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'segments') <> 'array' THEN
        RAISE EXCEPTION
          'multisport metrics require numeric totalTimeSeconds and array segments';
      END IF;

    WHEN 'obstacle_race' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'timeSeconds') <> 'number' THEN
        RAISE EXCEPTION 'obstacle_race metrics require numeric timeSeconds';
      END IF;
      IF NEW.metrics_payload ? 'distanceMeters'
         AND jsonb_typeof(NEW.metrics_payload -> 'distanceMeters') <> 'number' THEN
        RAISE EXCEPTION
          'obstacle_race distanceMeters must be numeric when provided';
      END IF;

    WHEN 'hyrox' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'totalTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'roxzoneTimeSeconds') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'division') <> 'string' THEN
        RAISE EXCEPTION
          'hyrox metrics require totalTimeSeconds, roxzoneTimeSeconds, and division';
      END IF;

    WHEN 'powerlifting' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'squatKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'benchKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'deadliftKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'totalKg') <> 'number'
         OR jsonb_typeof(NEW.metrics_payload -> 'federation') <> 'string' THEN
        RAISE EXCEPTION
          'powerlifting metrics require squatKg, benchKg, deadliftKg, totalKg, and federation';
      END IF;

    WHEN 'generic' THEN
      IF jsonb_typeof(NEW.metrics_payload -> 'primaryLabel') <> 'string'
         OR jsonb_typeof(NEW.metrics_payload -> 'primaryUnit') <> 'string'
         OR NOT (NEW.metrics_payload ? 'primaryValue')
         OR jsonb_typeof(NEW.metrics_payload -> 'primaryValue') = 'null' THEN
        RAISE EXCEPTION
          'generic metrics require primaryLabel, primaryUnit, and primaryValue';
      END IF;
  END CASE;

  -- Verification is decided here, never by the client. metadata_payload.
  -- distance_source is kept as the client's own label but no longer matters.
  IF NEW.verification_status = 'rejected' THEN
    NULL; -- a rejection stands (baseline behaviour)
  ELSIF NEW.deleted_at IS NULL AND NEW.linked_activity_id IS NOT NULL THEN
    _match := private.passport_activity_match(
      NEW.user_id, NEW.id, NEW.event_instance_id,
      NEW.linked_activity_id, NEW.metrics_payload
    );
    IF coalesce((_match ->> 'matched')::boolean, false) THEN
      NEW.verification_status := 'verified';
      NEW.proof_source := 'activity_match';
      NEW.proof_ref := NEW.linked_activity_id::text;
      NEW.verified_at := CASE
        WHEN TG_OP = 'UPDATE' AND OLD.verification_status = 'verified'
          THEN coalesce(OLD.verified_at, pg_catalog.now())
        ELSE pg_catalog.now()
      END;
    ELSE
      NEW.verification_status := 'claimed';
      NEW.verified_at := NULL;
    END IF;
  ELSE
    NEW.verification_status := 'claimed';
    NEW.verified_at := NULL;
  END IF;

  IF NEW.is_pinned_highlight THEN
    -- The invoker definition ran this count under the caller's RLS, which
    -- hides soft-deleted rows from an authenticated caller (uep_select). As
    -- SECURITY DEFINER it must exclude them explicitly for that caller;
    -- privileged callers (service role, definer functions) bypassed RLS and
    -- keep counting them.
    SELECT count(*)
      INTO _pin_count
      FROM public.user_event_participations AS uep
     WHERE uep.user_id = NEW.user_id
       AND uep.is_pinned_highlight = true
       AND uep.id IS DISTINCT FROM NEW.id
       AND (uep.deleted_at IS NULL
            OR (auth.jwt() ->> 'role') IS DISTINCT FROM 'authenticated');

    IF _pin_count >= 3 THEN
      RAISE EXCEPTION 'Cannot pin more than 3 highlights';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.user_event_participation_prepare()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_event_participation_prepare()
  TO service_role;

-- Read-only impact report: how many stored statuses differ from what the
-- server would decide today. Nothing is rewritten; a row is re-decided the
-- next time it is saved.
CREATE FUNCTION private.passport_verification_drift()
RETURNS TABLE (
  stored_status text,
  server_status text,
  reason text,
  entries bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT uep.verification_status,
         CASE
           WHEN uep.verification_status = 'rejected' THEN 'rejected'
           WHEN uep.linked_activity_id IS NULL THEN 'claimed'
           WHEN coalesce((m.result ->> 'matched')::boolean, false) THEN 'verified'
           ELSE 'claimed'
         END,
         coalesce(m.result ->> 'reason', 'no_linked_activity'),
         count(*)
    FROM public.user_event_participations AS uep
    LEFT JOIN LATERAL (
      SELECT private.passport_activity_match(
        uep.user_id, uep.id, uep.event_instance_id,
        uep.linked_activity_id, uep.metrics_payload
      ) AS result
    ) AS m ON uep.linked_activity_id IS NOT NULL
   WHERE uep.deleted_at IS NULL
   GROUP BY 1, 2, 3
   ORDER BY 1, 2, 3;
$function$;

REVOKE ALL ON FUNCTION private.passport_verification_drift()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.passport_verification_drift() TO service_role;

COMMENT ON FUNCTION private.passport_verification_drift() IS
  'Operator report (aggregate counts only): stored passport verification '
  'status versus the server decision. Does not modify rows.';

-- ---------------------------------------------------------------------------
-- (d) Personal records with the calendar-year distance the badges read
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.personal_records_for(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_exercises jsonb;
  v_cardio jsonb;
  v_timezone text := 'UTC';
  v_year_start timestamptz;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('exercise_records', '{}'::jsonb,
                              'cardio_records', '{}'::jsonb);
  END IF;

  SELECT CASE
           WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z
                         WHERE z.name = profile.timezone)
             THEN profile.timezone
           ELSE 'UTC'
         END
    INTO v_timezone
    FROM public.user_profiles AS profile
   WHERE profile.id = p_user_id;
  v_timezone := coalesce(v_timezone, 'UTC');
  v_year_start := pg_catalog.date_trunc(
    'year', pg_catalog.now() AT TIME ZONE v_timezone
  ) AT TIME ZONE v_timezone;

  WITH raw_sets AS (
    SELECT
      COALESCE(
        'exercise:' || we.exercise_id::text,
        'user_exercise:' || we.user_exercise_id::text,
        'label:' || public.build_exercise_display_name(
          COALESCE(e.canonical_name, ue.canonical_name),
          COALESCE(e.variation, ue.variation)
        ) || '|' || COALESCE(COALESCE(e.equipment, ue.equipment), '')
      ) AS exercise_key,
      public.build_exercise_display_name(
        COALESCE(e.canonical_name, ue.canonical_name),
        COALESCE(e.variation, ue.variation)
      ) AS display_name,
      COALESCE(e.equipment, ue.equipment, '') AS equipment,
      COALESCE(es.effective_total_resistance_kg, es.weight_kg)::double precision AS load_kg,
      COALESCE(es.reps, 0)::int AS reps,
      (
        COALESCE(es.effective_total_resistance_kg, es.weight_kg) *
        COALESCE(es.reps, 0)
      )::double precision AS volume_kg,
      w.logged_at,
      w.id AS workout_id,
      es.set_number
    FROM public.exercise_sets es
    JOIN public.workout_exercises we ON we.id = es.workout_exercise_id
    JOIN public.workouts w ON w.id = we.workout_id
    LEFT JOIN public.exercises e ON e.id = we.exercise_id
    LEFT JOIN public.user_exercises ue ON ue.id = we.user_exercise_id
    WHERE w.user_id = p_user_id
      AND es.is_completed = true
      AND COALESCE(e.canonical_name, ue.canonical_name) IS NOT NULL
  ),
  ranked_sets AS (
    SELECT
      raw_sets.*,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS weight_rank,
      ROW_NUMBER() OVER (
        PARTITION BY exercise_key
        ORDER BY volume_kg DESC NULLS LAST, load_kg DESC NULLS LAST, reps DESC,
          logged_at DESC NULLS LAST, workout_id DESC, set_number DESC
      ) AS volume_rank
    FROM raw_sets
  )
  SELECT COALESCE(jsonb_object_agg(exercise_key, jsonb_build_object(
    'exercise_key', exercise_key,
    'display_name', display_name,
    'equipment', equipment,
    'best_weight_kg', best_weight_kg,
    'best_weight_workout_id', best_weight_workout_id,
    'best_volume_kg', best_volume_kg,
    'best_volume_workout_id', best_volume_workout_id,
    'best_volume_weight_kg', best_volume_weight_kg,
    'best_volume_reps', best_volume_reps,
    'total_volume_kg', total_volume_kg,
    'set_count', set_count
  )), '{}'::jsonb)
  INTO v_exercises
  FROM (
    SELECT
      exercise_key,
      display_name,
      equipment,
      MAX(load_kg) AS best_weight_kg,
      MAX(CASE WHEN weight_rank = 1 THEN workout_id END) AS best_weight_workout_id,
      MAX(CASE WHEN volume_rank = 1 THEN volume_kg END) AS best_volume_kg,
      MAX(CASE WHEN volume_rank = 1 THEN workout_id END) AS best_volume_workout_id,
      MAX(CASE WHEN volume_rank = 1 THEN load_kg END) AS best_volume_weight_kg,
      MAX(CASE WHEN volume_rank = 1 THEN reps END) AS best_volume_reps,
      SUM(volume_kg) AS total_volume_kg,
      COUNT(*) AS set_count
    FROM ranked_sets
    GROUP BY 1, 2, 3
  ) sub;

  WITH raw_activities AS (
    SELECT
      id,
      activity_type,
      distance_m,
      duration_seconds,
      start_time
    FROM public.health_activities
    WHERE user_id = p_user_id
      AND activity_type NOT IN ('strength_training', 'other')
  ),
  ranked_activities AS (
    SELECT
      raw_activities.*,
      ROW_NUMBER() OVER (
        PARTITION BY activity_type
        ORDER BY distance_m DESC NULLS LAST, start_time DESC NULLS LAST, id DESC
      ) AS distance_rank,
      ROW_NUMBER() OVER (
        PARTITION BY activity_type
        ORDER BY duration_seconds DESC NULLS LAST, start_time DESC NULLS LAST, id DESC
      ) AS duration_rank
    FROM raw_activities
  )
  SELECT COALESCE(jsonb_object_agg(activity_type, jsonb_build_object(
    'best_distance_m', best_distance_m,
    'best_distance_activity_id', best_distance_activity_id,
    'best_duration_s', best_duration_s,
    'best_duration_activity_id', best_duration_activity_id,
    'total_distance_m', total_distance_m,
    'activity_count', activity_count,
    'total_distance_year_m', total_distance_year_m,
    'activity_count_year', activity_count_year
  )), '{}'::jsonb)
  INTO v_cardio
  FROM (
    SELECT
      activity_type,
      MAX(distance_m) AS best_distance_m,
      MAX(CASE WHEN distance_rank = 1 THEN id END) AS best_distance_activity_id,
      MAX(duration_seconds) AS best_duration_s,
      MAX(CASE WHEN duration_rank = 1 THEN id END) AS best_duration_activity_id,
      SUM(distance_m) AS total_distance_m,
      COUNT(*) AS activity_count,
      COALESCE(SUM(distance_m) FILTER (WHERE start_time >= v_year_start), 0)
        AS total_distance_year_m,
      COUNT(*) FILTER (WHERE start_time >= v_year_start) AS activity_count_year
    FROM ranked_activities
    GROUP BY activity_type
  ) sub;

  RETURN jsonb_build_object(
    'exercise_records', v_exercises,
    'cardio_records', v_cardio
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.personal_records_for(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.personal_records_for(uuid) TO service_role;

COMMENT ON FUNCTION private.personal_records_for(uuid) IS
  'Exercise and cardio bests for one user (the body of get_personal_records), '
  'including calendar-year distance in the profile time zone. Shared by the '
  'app RPC and the server badge evaluator.';

CREATE OR REPLACE FUNCTION public.get_personal_records()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;
  RETURN private.personal_records_for(v_caller);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_personal_records() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_personal_records()
  TO authenticated, service_role;

COMMENT ON FUNCTION public.get_personal_records() IS
  'Returns the caller''s exercise bests (best weight, best reps, total volume) '
  'and cardio bests (best distance, best duration, totals, calendar-year '
  'distance total_distance_year_m and activity_count_year) per '
  'exercise/activity.';

NOTIFY pgrst, 'reload schema';

COMMIT;
