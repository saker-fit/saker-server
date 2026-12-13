-- Normalized forward migration copied byte-for-byte from the immutable
-- historical artifact before this provenance header:
-- supabase_v124_fit_activity_profile_sync.sql
-- Source SHA-256: d1b9c1446c754f1f6be9d19dbe660450328595e1f47ac5df2966f5a9c56d069e

-- ============================================================================
-- V124 - Profile-uploaded FIT activities in Log and Social
-- ============================================================================
-- Keeps the existing FIT upload RPC signature while ensuring every successful
-- new, matched, or duplicate profile upload has an idempotent activity post.
-- Explicitly deleted posts stay deleted, and social moderation failures never
-- roll back the caller-owned health activity needed by the Log page.

BEGIN;

CREATE OR REPLACE FUNCTION public.match_or_insert_fit_activity(
  p_fit_file_hash     TEXT,
  p_activity_type     TEXT,
  p_name              TEXT,
  p_start_time        TIMESTAMPTZ,
  p_duration_seconds  INT              DEFAULT 0,
  p_distance_m        DOUBLE PRECISION DEFAULT 0,
  p_calories          INT              DEFAULT 0,
  p_avg_hr            INT              DEFAULT 0,
  p_max_hr            INT              DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id         UUID := auth.uid();
  v_row             RECORD;
  v_activity_status TEXT;
  v_post_id         UUID;
  v_post_deleted    BOOLEAN := false;
  v_post_status     TEXT := 'not_attempted';
  v_visibility      TEXT := 'followers';
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  SELECT *
    INTO v_row
    FROM public.health_activities
   WHERE user_id = v_user_id
     AND fit_file_hash = p_fit_file_hash;

  IF FOUND THEN
    v_activity_status := 'duplicate';
  ELSE
    SELECT *
      INTO v_row
      FROM public.health_activities
     WHERE user_id = v_user_id
       AND activity_type = p_activity_type
       AND start_time BETWEEN p_start_time - interval '5 minutes'
                          AND p_start_time + interval '5 minutes'
     ORDER BY abs(extract(epoch FROM (start_time - p_start_time)))
     LIMIT 1;

    IF FOUND THEN
      UPDATE public.health_activities
         SET fit_file_hash = p_fit_file_hash,
             avg_hr = GREATEST(avg_hr, p_avg_hr),
             max_hr = GREATEST(COALESCE(max_hr, 0), p_max_hr),
             distance_m = GREATEST(distance_m, p_distance_m),
             calories = GREATEST(calories, p_calories),
             duration_seconds = GREATEST(
               duration_seconds,
               p_duration_seconds
             )
       WHERE id = v_row.id
       RETURNING * INTO v_row;
      v_activity_status := 'matched';
    ELSE
      INSERT INTO public.health_activities (
        user_id,
        external_id,
        activity_type,
        name,
        start_time,
        duration_seconds,
        distance_m,
        calories,
        avg_hr,
        max_hr,
        source,
        fit_file_hash,
        logged_at
      ) VALUES (
        v_user_id,
        'fit_file_' || p_fit_file_hash,
        p_activity_type,
        p_name,
        p_start_time,
        p_duration_seconds,
        p_distance_m,
        p_calories,
        p_avg_hr,
        p_max_hr,
        'fit_file',
        p_fit_file_hash,
        now()
      )
      RETURNING * INTO v_row;
      v_activity_status := 'inserted';
    END IF;
  END IF;

  SELECT up.id, up.deleted
    INTO v_post_id, v_post_deleted
    FROM public.user_posts up
   WHERE up.user_id = v_user_id
     AND up.activity_id = v_row.id
   ORDER BY up.deleted ASC, up.updated_at DESC
   LIMIT 1;

  IF v_post_id IS NOT NULL AND NOT COALESCE(v_post_deleted, false) THEN
    v_post_status := 'existing';
  ELSIF v_post_id IS NOT NULL AND COALESCE(v_post_deleted, false) THEN
    -- A deliberate delete is a stronger signal than a repeated file upload.
    v_post_id := NULL;
    v_post_status := 'deleted';
  ELSIF public._is_user_socially_suspended(v_user_id) THEN
    v_post_status := 'suspended';
  ELSE
    SELECT CASE COALESCE(
             profile.privacy_settings ->> 'show_workouts',
             'followers'
           )
             WHEN 'public' THEN 'public'
             WHEN 'followers' THEN 'followers'
             ELSE 'nobody'
           END
      INTO v_visibility
      FROM public.user_profiles profile
     WHERE profile.id = v_user_id;
    v_visibility := COALESCE(v_visibility, 'followers');

    BEGIN
      v_post_id := public.create_activity_post(
        v_row.id,
        NULL,
        v_visibility,
        NULL
      );
      v_post_status := 'created';
    EXCEPTION WHEN OTHERS THEN
      -- Activity history is the primary write. Keep it available in Log if
      -- the optional social integration is temporarily unable to create a post.
      v_post_id := NULL;
      v_post_status := 'error';
      RAISE WARNING
        'FIT activity % saved but its social post could not be created (SQLSTATE %)',
        v_row.id,
        SQLSTATE;
    END;
  END IF;

  RETURN jsonb_build_object(
    'status', v_activity_status,
    'id', v_row.id,
    'name', v_row.name,
    'post_id', v_post_id,
    'post_status', v_post_status
  );
END;
$$;

COMMENT ON FUNCTION public.match_or_insert_fit_activity(
  TEXT,
  TEXT,
  TEXT,
  TIMESTAMPTZ,
  INT,
  DOUBLE PRECISION,
  INT,
  INT,
  INT
) IS
  'Idempotently stores a caller-owned FIT activity and ensures its privacy-aware activity post without reviving deleted posts.';

REVOKE ALL ON FUNCTION public.match_or_insert_fit_activity(
  TEXT,
  TEXT,
  TEXT,
  TIMESTAMPTZ,
  INT,
  DOUBLE PRECISION,
  INT,
  INT,
  INT
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.match_or_insert_fit_activity(
  TEXT,
  TEXT,
  TEXT,
  TIMESTAMPTZ,
  INT,
  DOUBLE PRECISION,
  INT,
  INT,
  INT
) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
