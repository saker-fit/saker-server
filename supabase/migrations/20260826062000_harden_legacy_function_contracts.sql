-- Forward-only remediation for three legacy through-v125 function contracts.
--
-- This migration intentionally leaves every previously applied migration and
-- the evidenced LF-P5b artifact unchanged. It restores the active exercise
-- leaderboard, makes Hevy fingerprinting resolve pgcrypto deterministically,
-- and keeps the event-share capability resolver fail-closed for unpublished
-- official events while satisfying its declared integer return contract.

BEGIN;

DO $preflight$
BEGIN
  IF to_regprocedure(
    'public.get_exercise_leaderboard(uuid,uuid)'
  ) IS NULL THEN
    RAISE EXCEPTION
      'function remediation requires get_exercise_leaderboard(uuid,uuid)';
  END IF;

  IF to_regprocedure('public.import_hevy_workout(jsonb)') IS NULL THEN
    RAISE EXCEPTION
      'function remediation requires import_hevy_workout(jsonb)';
  END IF;

  IF to_regprocedure('public.resolve_event_share_token(text)') IS NULL THEN
    RAISE EXCEPTION
      'function remediation requires resolve_event_share_token(text)';
  END IF;

  IF to_regprocedure('extensions.digest(text,text)') IS NULL THEN
    RAISE EXCEPTION
      'function remediation requires extensions.digest(text,text)';
  END IF;

  IF to_regclass('public.user_follows') IS NULL THEN
    RAISE EXCEPTION
      'function remediation requires public.user_follows';
  END IF;
END
$preflight$;

-- The legacy body referenced the removed relation public.follows. Keep the
-- established self-plus-visible-followers product contract, but make ranking
-- deterministic and exclude socially suspended followed accounts.
CREATE OR REPLACE FUNCTION public.get_exercise_leaderboard(
  p_exercise_id uuid DEFAULT NULL::uuid,
  p_user_exercise_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'authentication required';
  END IF;

  WITH visible_users AS (
    SELECT v_caller AS user_id

    UNION

    SELECT follow.following_id AS user_id
    FROM public.user_follows AS follow
    WHERE follow.follower_id = v_caller
      AND follow.status = 'accepted'
      AND NOT public._is_user_socially_suspended(follow.following_id)
      AND public._can_see_section(
        v_caller,
        follow.following_id,
        'show_workouts'
      )
  ),
  user_bests AS (
    SELECT
      workout.user_id,
      pg_catalog.max(exercise_set.weight_kg) AS best_weight_kg
    FROM public.exercise_sets AS exercise_set
    JOIN public.workout_exercises AS workout_exercise
      ON workout_exercise.id = exercise_set.workout_exercise_id
    JOIN public.workouts AS workout
      ON workout.id = workout_exercise.workout_id
    WHERE exercise_set.is_completed = true
      AND exercise_set.weight_kg > 0
      AND workout.user_id IN (
        SELECT visible.user_id
        FROM visible_users AS visible
      )
      AND (
        (
          p_exercise_id IS NOT NULL
          AND workout_exercise.exercise_id = p_exercise_id
        )
        OR (
          p_user_exercise_id IS NOT NULL
          AND workout_exercise.user_exercise_id = p_user_exercise_id
        )
      )
    GROUP BY workout.user_id
  ),
  ranked_bests AS (
    SELECT
      best.user_id,
      best.best_weight_kg,
      pg_catalog.row_number() OVER (
        ORDER BY best.best_weight_kg DESC, best.user_id
      ) AS rank
    FROM user_bests AS best
  )
  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'user_id', ranked.user_id,
      'display_name', COALESCE(profile.display_name, 'User'),
      'avatar_url', profile.avatar_url,
      'best_weight_kg', ranked.best_weight_kg,
      'rank', ranked.rank
    )
    ORDER BY ranked.best_weight_kg DESC, ranked.user_id
  )
  INTO v_result
  FROM ranked_bests AS ranked
  LEFT JOIN public.user_profiles AS profile
    ON profile.id = ranked.user_id;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_exercise_leaderboard(uuid, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_exercise_leaderboard(uuid, uuid)
  FROM anon;
GRANT EXECUTE ON FUNCTION public.get_exercise_leaderboard(uuid, uuid)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.get_exercise_leaderboard(uuid, uuid) IS
  'Returns the caller and accepted, privacy-visible, nonsuspended follows '
  'ranked by completed-set weight for one catalog or custom exercise.';

-- The function is invoker-rights and already schema-qualifies application
-- relations. pgcrypto lives in extensions, so use only the two controlled
-- system/extension schemas for its remaining unqualified built-ins.
ALTER FUNCTION public.import_hevy_workout(jsonb)
  SET search_path = pg_catalog, extensions;

REVOKE ALL ON FUNCTION public.import_hevy_workout(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.import_hevy_workout(jsonb) FROM anon;
GRANT EXECUTE ON FUNCTION public.import_hevy_workout(jsonb)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.import_hevy_workout(jsonb) IS
  'Imports one caller-owned Hevy workout idempotently; null external IDs use '
  'a caller-scoped SHA-256 fingerprint resolved from extensions.pgcrypto.';

-- This remains an authenticated capability-token resolver. A linked official
-- event is discloseable only while its catalog row is published. Published
-- parent metadata is joined explicitly so an unpublished parent cannot leak
-- through this SECURITY DEFINER function.
CREATE OR REPLACE FUNCTION public.resolve_event_share_token(p_token text)
RETURNS TABLE(
  token_status text,
  event_name text,
  event_date date,
  location_string text,
  visibility text,
  status text,
  canonical_distance_meters integer,
  website_url text,
  official_svg_url text,
  sport_key text,
  parent_event_id uuid,
  parent_event_name text,
  metadata jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'authentication required';
  END IF;

  RETURN QUERY
  WITH token_row AS (
    SELECT
      share_token.token,
      share_token.event_instance_id,
      share_token.expires_at,
      share_token.revoked_at
    FROM public.event_share_tokens AS share_token
    WHERE share_token.token = p_token
    LIMIT 1
  ),
  resolved AS (
    SELECT
      CASE
        WHEN candidate.token IS NULL THEN 'expired'
        WHEN candidate.revoked_at IS NOT NULL THEN 'revoked'
        WHEN candidate.expires_at IS NOT NULL
          AND candidate.expires_at <= pg_catalog.now() THEN 'expired'
        WHEN event_instance.id IS NULL THEN 'unavailable'
        WHEN event_instance.status IS DISTINCT FROM 'published'
          THEN 'unavailable'
        WHEN event_instance.official_event_id IS NOT NULL
          AND (
            official_event.id IS NULL
            OR NOT COALESCE(official_event.is_published, false)
          ) THEN 'unavailable'
        ELSE 'active'
      END AS resolved_status,
      (
        candidate.token IS NOT NULL
        AND candidate.revoked_at IS NULL
        AND (
          candidate.expires_at IS NULL
          OR candidate.expires_at > pg_catalog.now()
        )
        AND event_instance.id IS NOT NULL
        AND event_instance.status = 'published'
        AND (
          event_instance.official_event_id IS NULL
          OR (
            official_event.id IS NOT NULL
            AND COALESCE(official_event.is_published, false)
          )
        )
      ) AS can_disclose,
      event_instance.name,
      event_instance.date,
      event_instance.location_string,
      event_instance.visibility,
      event_instance.status AS event_status,
      official_event.canonical_distance_meters,
      official_event.website_url,
      official_event.official_svg_url,
      official_event.sport_key,
      parent_event.id AS published_parent_event_id,
      parent_event.name AS published_parent_event_name,
      official_event.metadata
    FROM (SELECT 1 AS singleton) AS singleton
    LEFT JOIN token_row AS candidate ON true
    LEFT JOIN public.event_instances AS event_instance
      ON event_instance.id = candidate.event_instance_id
    LEFT JOIN public.official_events AS official_event
      ON official_event.id = event_instance.official_event_id
    LEFT JOIN public.official_events AS parent_event
      ON parent_event.id = official_event.parent_event_id
     AND COALESCE(parent_event.is_published, false)
  )
  SELECT
    result.resolved_status,
    CASE WHEN result.can_disclose THEN result.name END,
    CASE WHEN result.can_disclose THEN result.date END,
    CASE WHEN result.can_disclose THEN result.location_string END,
    CASE WHEN result.can_disclose THEN result.visibility END,
    CASE WHEN result.can_disclose THEN result.event_status END,
    CASE
      WHEN result.can_disclose
        THEN result.canonical_distance_meters::integer
    END,
    CASE WHEN result.can_disclose THEN result.website_url END,
    CASE WHEN result.can_disclose THEN result.official_svg_url END,
    CASE WHEN result.can_disclose THEN result.sport_key END,
    CASE WHEN result.can_disclose THEN result.published_parent_event_id END,
    CASE WHEN result.can_disclose THEN result.published_parent_event_name END,
    CASE WHEN result.can_disclose THEN result.metadata END
  FROM resolved AS result;
END;
$function$;

REVOKE ALL ON FUNCTION public.resolve_event_share_token(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_event_share_token(text) FROM anon;
GRANT EXECUTE ON FUNCTION public.resolve_event_share_token(text)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.resolve_event_share_token(text) IS
  'Resolves one authenticated capability token while withholding inactive or '
  'unpublished official-event metadata.';

COMMIT;
