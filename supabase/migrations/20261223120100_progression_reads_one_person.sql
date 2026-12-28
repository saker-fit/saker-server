-- Forward only: an XP update reads only that person's sets.
--
-- Load test of December 22, 2026 (docs/release/LOAD_TEST_2026-12-22.md):
-- private.performance_activity_canonical added up every set of every workout of
-- every person before keeping the one asked for. The XP job, the nightly update
-- and challenge progress all read it for one person at a time. With 1,000 people
-- one update took about 4 seconds; with 10,000 a single update used more than
-- 1.6 GB of memory and stopped the database.
--
-- Now the sets are added up per workout, after the person is known. The columns,
-- the rows and every number are the same.
--
-- The job also takes 150 people a run instead of 50. An update now takes under
-- 0.1 seconds, and 50 every two minutes would need almost 7 hours to get through
-- 10,000 people each night. The job's own 30 second limit is unchanged.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE VIEW private.performance_activity_canonical
WITH (security_invoker = false) AS
 WITH candidates AS (
         SELECT a.user_id,
            'official_arena'::text AS source_type,
            a.source_id,
            a.occurred_at,
            a.modality,
            a.duration_seconds,
            a.distance_meters,
            a.avg_hr,
            a.max_hr,
            a.strength_volume_kg,
            a.completed_sets,
            a.evidence_class,
            a.source_rank,
            a.duplicate_key
           FROM private.performance_arena_results_source a
        UNION ALL
         SELECT h.user_id,
            'health_activity'::text AS text,
            (h.id)::text AS id,
            h.start_time,
                CASE
                    WHEN (lower(COALESCE(h.activity_type, h.name, ''::text)) ~~ '%run%'::text) THEN 'run'::text
                    WHEN (lower(COALESCE(h.activity_type, h.name, ''::text)) ~~ '%walk%'::text) THEN 'walk'::text
                    WHEN (lower(COALESCE(h.activity_type, h.name, ''::text)) ~~ '%bike%'::text) THEN 'bike'::text
                    WHEN (lower(COALESCE(h.activity_type, h.name, ''::text)) ~~ '%strength%'::text) THEN 'strength'::text
                    ELSE 'other'::text
                END AS "case",
            GREATEST(COALESCE(h.duration_seconds, 0), 0) AS "greatest",
            (GREATEST(COALESCE(h.distance_m, (0)::double precision), (0)::double precision))::numeric AS "greatest",
            (h.avg_hr)::numeric AS avg_hr,
            (h.max_hr)::numeric AS max_hr,
            (0)::numeric AS "numeric",
            0,
                CASE
                    WHEN (COALESCE(h.manual_overrides, '{}'::jsonb) <> '{}'::jsonb) THEN 'edited'::text
                    WHEN (lower(COALESCE(h.source, 'manual'::text)) = ANY (ARRAY['manual'::text, 'user'::text])) THEN 'manual'::text
                    WHEN (private.health_activity_recording_method(h.recording_method, h.summary) = 'manual'::text) THEN 'manual'::text
                    ELSE 'device'::text
                END AS "case",
                CASE
                    WHEN (lower(COALESCE(h.source, 'manual'::text)) = ANY (ARRAY['manual'::text, 'user'::text])) THEN 1
                    WHEN (private.health_activity_recording_method(h.recording_method, h.summary) = 'manual'::text) THEN 1
                    WHEN (COALESCE(h.manual_overrides, '{}'::jsonb) <> '{}'::jsonb) THEN 2
                    ELSE 4
                END AS "case",
            COALESCE(NULLIF(h.fit_file_hash, ''::text), concat_ws(':'::text, (h.user_id)::text, (date_trunc('minute'::text, h.start_time))::text, (round(COALESCE(h.distance_m, (0)::double precision)))::text, (COALESCE(h.duration_seconds, 0))::text)) AS "coalesce"
           FROM health_activities h
        UNION ALL
         SELECT w.user_id,
            'logged_workout'::text AS text,
            (w.id)::text AS id,
            w.logged_at,
            'strength'::text AS text,
            GREATEST(COALESCE(w.duration_seconds, 0), 0) AS "greatest",
            (0)::numeric AS "numeric",
            (w.average_hr)::numeric AS average_hr,
            (w.max_hr)::numeric AS max_hr,
            COALESCE(ss.strength_volume_kg, (0)::double precision) AS "coalesce",
            (COALESCE(ss.completed_sets, (0)::bigint))::integer AS "coalesce",
                CASE
                    WHEN (lower(COALESCE(w.external_source, 'manual'::text)) = ANY (ARRAY['manual'::text, 'user'::text])) THEN 'manual'::text
                    WHEN (lower(COALESCE(w.external_source, ''::text)) = ANY (ARRAY['saker'::text, 'saker_recorded'::text])) THEN 'saker_recorded'::text
                    ELSE 'device'::text
                END AS "case",
                CASE
                    WHEN (lower(COALESCE(w.external_source, 'manual'::text)) = ANY (ARRAY['manual'::text, 'user'::text])) THEN 1
                    WHEN (lower(COALESCE(w.external_source, ''::text)) = ANY (ARRAY['saker'::text, 'saker_recorded'::text])) THEN 3
                    ELSE 4
                END AS "case",
            COALESCE(NULLIF(w.external_fingerprint, ''::text), concat_ws(':'::text, (w.user_id)::text, (date_trunc('minute'::text, w.logged_at))::text, (COALESCE(w.duration_seconds, 0))::text, (round(COALESCE(ss.strength_volume_kg, (0)::double precision)))::text)) AS "coalesce"
           FROM (workouts w
             LEFT JOIN LATERAL (
               SELECT count(*) FILTER (WHERE es.is_completed) AS completed_sets,
                  COALESCE(sum((GREATEST(COALESCE((es.effective_total_resistance_kg)::double precision, es.weight_kg, (0)::double precision), (0)::double precision) * (GREATEST(COALESCE(es.reps, 0), 0))::double precision)) FILTER (WHERE es.is_completed), (0)::double precision) AS strength_volume_kg
                 FROM (workout_exercises we
                   JOIN exercise_sets es ON ((es.workout_exercise_id = we.id)))
                WHERE (we.workout_id = w.id)
             ) ss ON (true))
          WHERE (w.completion_status = ANY (ARRAY['completed_pending_metrics'::text, 'finalized'::text]))
        UNION ALL
         SELECT ws.user_id,
            'saker_workout'::text AS text,
            ws.source_id,
            ws.occurred_at,
            ws.modality,
            ws.duration_seconds,
            ws.distance_meters,
            ws.avg_hr,
            ws.max_hr,
            ws.strength_volume_kg,
            ws.completed_sets,
            ws.evidence_class,
            ws.source_rank,
            ws.duplicate_key
           FROM private.performance_saker_sessions_source ws
        UNION ALL
         SELECT s.user_id,
            'arena_summary'::text AS text,
            (s.id)::text AS id,
            COALESCE(s.ended_at, s.started_at) AS "coalesce",
                CASE
                    WHEN (lower(COALESCE(s.activity_type, ''::text)) ~~ '%run%'::text) THEN 'run'::text
                    WHEN (lower(COALESCE(s.activity_type, ''::text)) ~~ '%walk%'::text) THEN 'walk'::text
                    WHEN (lower(COALESCE(s.activity_type, ''::text)) ~~ '%bike%'::text) THEN 'bike'::text
                    ELSE 'hybrid'::text
                END AS "case",
            GREATEST(COALESCE(s.duration_seconds, 0), 0) AS "greatest",
            (GREATEST(COALESCE(s.distance_meters, (0)::double precision), (0)::double precision))::numeric AS "greatest",
            (s.avg_hr_bpm)::numeric AS avg_hr_bpm,
            NULL::numeric AS "numeric",
            (0)::numeric AS "numeric",
            0,
                CASE
                    WHEN (s.edited_at IS NULL) THEN 'saker_recorded'::text
                    ELSE 'edited'::text
                END AS "case",
                CASE
                    WHEN (s.edited_at IS NULL) THEN 3
                    ELSE 2
                END AS "case",
            concat_ws(':'::text, (s.user_id)::text, (date_trunc('minute'::text, COALESCE(s.ended_at, s.started_at)))::text, (round(COALESCE(s.distance_meters, (0)::double precision)))::text, (COALESCE(s.duration_seconds, 0))::text) AS concat_ws
           FROM arena_session_summaries s
          WHERE ((s.user_id IS NOT NULL) AND (s.deleted_at IS NULL) AND (s.hidden_at IS NULL) AND (NOT s.is_test_activity))
        ), eligible AS (
         SELECT c.user_id,
            c.source_type,
            c.source_id,
            c.occurred_at,
            c.modality,
            c.duration_seconds,
            c.distance_meters,
            c.avg_hr,
            c.max_hr,
            c.strength_volume_kg,
            c.completed_sets,
            c.evidence_class,
            c.source_rank,
            c.duplicate_key
           FROM candidates c
          WHERE ((c.user_id IS NOT NULL) AND (c.occurred_at IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
                   FROM activity_performance_exclusions x
                  WHERE ((x.user_id = c.user_id) AND (x.source_type = c.source_type) AND (x.source_id = c.source_id) AND (x.restored_at IS NULL))))))
        ), ranked AS (
         SELECT e.user_id,
            e.source_type,
            e.source_id,
            e.occurred_at,
            e.modality,
            e.duration_seconds,
            e.distance_meters,
            e.avg_hr,
            e.max_hr,
            e.strength_volume_kg,
            e.completed_sets,
            e.evidence_class,
            e.source_rank,
            e.duplicate_key,
            row_number() OVER (PARTITION BY e.user_id, e.duplicate_key ORDER BY e.source_rank DESC, e.occurred_at DESC, e.source_id) AS duplicate_rank
           FROM eligible e
        )
 SELECT user_id,
    source_type,
    source_id,
    occurred_at,
    (occurred_at)::date AS activity_date,
    modality,
    duration_seconds,
    distance_meters,
    avg_hr,
    max_hr,
    strength_volume_kg,
    completed_sets,
    evidence_class,
    source_rank
   FROM ranked
  WHERE (duplicate_rank = 1);

SELECT cron.schedule('saker-progression-recompute', '1-59/2 * * * *',
  $job$select private.process_progression_recompute_queue(150);$job$);

COMMIT;
