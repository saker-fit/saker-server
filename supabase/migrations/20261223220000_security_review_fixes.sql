-- Security review, December 23, 2026. Functions only; no table and no row changes.
--   account_move_import   a made-up page could make posts the app itself never could: dated in the
--                         future, with pictures from other websites, or a Passport card that says
--                         "verified". Now a post is rebuilt from what is really there, samples go
--                         through save_my_activity_streams, and saved races have their usual cap.
--   ai_decide             one Saker Pro account can use at most a quarter of the day's AI budget.
--   invite_to_club        a moderator's invite no longer lifts a ban the owner made.
--   garmin_link_account   lets the Saker API ask "connect to @name?" before it links Garmin.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- A picture in the person's own folder: a storage path, or its public address on this server.
CREATE FUNCTION private.account_move_own_image(p_user uuid, p_ref text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT COALESCE(length(p_ref) <= 1024 AND p_ref !~ '\.\.' AND p_ref ~ (
    '^(https://yhjrpgjglzzwgzvffjmv\.supabase\.co/storage/v1/object/public/post-images/)?'
    || p_user::text || '/[A-Za-z0-9_./-]+$'), false);
$function$;
REVOKE ALL ON FUNCTION private.account_move_own_image(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.account_move_row(p_user uuid, p_move bigint, p_section text, p_table text, p_key text, p_input jsonb)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _row jsonb := private.account_move_clean(p_section, p_input);
  _old text := p_input ->> p_key;
  _ref record;
  _changed record;
  _new text;
  _parent_created boolean;
  _columns text;
  _text text;
  _claims text;
  _images text[];
  _written timestamptz;
BEGIN
  IF _row IS NULL OR _old IS NULL THEN
    RETURN 'skipped';
  END IF;

  IF p_section = 'templates_links' THEN
    UPDATE public.templates AS t
       SET latest_version_id = private.account_move_resolve(p_move, 'template_versions', _row ->> 'latest_version_id')::uuid
     WHERE t.owner_user_id = p_user AND t.latest_version_id IS NULL
       AND t.id = private.account_move_resolve(p_move, 'templates', _old)::uuid;
    RETURN 'linked';
  END IF;
  IF p_section = 'planned_workouts_links' THEN
    _new := (SELECT i.new_id FROM private.account_move_ids AS i
              WHERE i.move_id = p_move AND i.section = 'planned_workouts' AND i.old_id = _old AND i.created);
    IF _new IS NULL THEN
      RETURN 'linked';
    END IF;
    _row := _row || jsonb_build_object(
      'completed_workout_id', private.account_move_resolve(p_move, 'workouts', _row ->> 'completed_workout_id'),
      'completed_health_activity_id', private.account_move_resolve(p_move, 'health_activities', _row ->> 'completed_health_activity_id'),
      'superseded_by_planned_workout_id', private.account_move_resolve(p_move, 'planned_workouts', _row ->> 'superseded_by_planned_workout_id'));
    -- Arriving activities tick off planned workouts by themselves; the old account knows better.
    UPDATE public.planned_workouts AS t
       SET completed_workout_id = NULL, completed_health_activity_id = NULL
     WHERE t.user_id = p_user AND t.id <> _new::bigint
       AND (t.completed_workout_id = (_row ->> 'completed_workout_id')::bigint
            OR t.completed_health_activity_id = (_row ->> 'completed_health_activity_id')::bigint);
    UPDATE public.planned_workouts AS t
       SET is_completed = COALESCE((_row ->> 'is_completed')::boolean, false),
           completed_workout_id = (_row ->> 'completed_workout_id')::bigint,
           completed_health_activity_id = (_row ->> 'completed_health_activity_id')::bigint,
           superseded_by_planned_workout_id = (_row ->> 'superseded_by_planned_workout_id')::bigint
     WHERE t.id = _new::bigint AND t.user_id = p_user
       AND (t.is_completed, t.completed_workout_id, t.completed_health_activity_id, t.superseded_by_planned_workout_id)
           IS DISTINCT FROM (COALESCE((_row ->> 'is_completed')::boolean, false), (_row ->> 'completed_workout_id')::bigint,
             (_row ->> 'completed_health_activity_id')::bigint, (_row ->> 'superseded_by_planned_workout_id')::bigint);
    RETURN 'linked';
  END IF;

  IF EXISTS (SELECT 1 FROM private.account_move_ids AS i
              WHERE i.move_id = p_move AND i.section = p_section AND i.old_id = _old) THEN
    RETURN 'existing';
  END IF;

  IF p_section IN ('user_profiles', 'user_settings', 'user_privacy_settings', 'nutrition_goal_preferences') THEN
    PERFORM private.account_move_settings(p_user, p_section, _row);
    INSERT INTO private.account_move_ids VALUES (p_move, p_section, _old, p_user::text, true);
    RETURN 'added';
  END IF;

  _new := private.account_move_existing(p_user, p_section, _row);
  IF _new IS NOT NULL THEN
    INSERT INTO private.account_move_ids VALUES (p_move, p_section, _old, _new, false);
    RETURN 'existing';
  END IF;

  FOR _ref IN SELECT r.* FROM private.account_move_references() AS r WHERE r.section = p_section LOOP
    CONTINUE WHEN _row ->> _ref.column_name IS NULL AND _ref.kind = 'optional';
    IF _ref.kind = 'parent' THEN
      SELECT i.created INTO _parent_created FROM private.account_move_ids AS i
       WHERE i.move_id = p_move AND i.section = _ref.target AND i.old_id = _row ->> _ref.column_name;
      IF NOT _parent_created THEN
        RETURN 'existing';
      END IF;
    END IF;
    _new := private.account_move_resolve(p_move, _ref.target, _row ->> _ref.column_name);
    IF _new IS NULL AND _ref.kind <> 'optional' THEN
      RETURN 'skipped';
    END IF;
    _row := _row || jsonb_build_object(_ref.column_name, _new);
  END LOOP;

  -- Ids that had to change here, where a saved plan or post also writes them down.
  IF p_section IN ('template_versions', 'plan_sessions', 'planned_workouts', 'workout_sessions', 'exercise_sets',
                   'user_event_participations', 'user_posts') THEN
    _text := _row::text;
    FOR _changed IN SELECT i.old_id, i.new_id FROM private.account_move_ids AS i
       WHERE i.move_id = p_move AND i.new_id <> i.old_id AND position(i.old_id IN _text) > 0
         AND i.section IN ('user_exercises', 'equipment_instances', 'templates', 'template_versions',
                           'event_instances', 'user_event_participations') LOOP
      _text := replace(_text, _changed.old_id, _changed.new_id);
    END LOOP;
    _row := _text::jsonb;
  END IF;

  -- Never taken from the page: who owns it, how it syncs, what a moderator or Saker decided.
  _row := _row - ARRAY['sync_id', 'server_version', 'sync_updated_at', 'sync_uuid_identity', 'metric_sources',
    'moderation_hidden', 'moderation_hidden_reason', 'moderation_hidden_source', 'moderation_hidden_at',
    'moderation_hidden_by_user_id', 'moderation_restored_at', 'moderation_restored_by_user_id',
    'verification_status', 'verified_at', 'verification_score', 'verification_notes', 'proof_source', 'proof_ref',
    'gym_id', 'location_id'];
  _row := _row || jsonb_build_object('user_id', p_user);

  CASE p_section
    WHEN 'equipment_brands' THEN
      _row := _row || '{"is_system":false}';
    WHEN 'equipment_instances' THEN
      _row := _row || jsonb_build_object('scope', 'user', 'owner_user_id', p_user, 'created_by_user_id', p_user);
    WHEN 'templates' THEN
      _row := (_row - 'latest_version_id') || jsonb_build_object('origin', 'user', 'owner_user_id', p_user);
    WHEN 'template_versions' THEN
      _row := _row || jsonb_build_object('created_by_user_id', p_user);
      IF _row ->> 'duplicated_from_template_id' IS NULL OR _row ->> 'duplicated_from_version_id' IS NULL THEN
        _row := _row - ARRAY['duplicated_from_template_id', 'duplicated_from_version_id'];
      END IF;
    WHEN 'plan_sessions', 'planned_workouts', 'workout_sessions' THEN
      IF _row ->> 'source_template_id' IS NULL OR _row ->> 'source_template_version_id' IS NULL THEN
        _row := _row || '{"source_template_id":null,"source_template_version_id":null}';
        -- The saved session names its template too, and the two must agree.
        _text := CASE p_section WHEN 'workout_sessions' THEN 'start_snapshot' ELSE 'session_snapshot' END;
        IF jsonb_typeof(_row -> _text -> 'provenance') = 'object' THEN
          _row := jsonb_set(_row, ARRAY[_text, 'provenance'],
            (_row -> _text -> 'provenance') || '{"sourceTemplateId":null,"sourceTemplateVersionId":null}');
        END IF;
      END IF;
      IF p_section = 'planned_workouts' THEN
        _row := _row - ARRAY['completed_workout_id', 'completed_health_activity_id', 'superseded_by_planned_workout_id'];
      END IF;
      IF p_section = 'plan_sessions' AND _row ->> 'detached_from_template_version_id' IS NULL THEN
        _row := jsonb_set(_row, '{session_snapshot,provenance,detachedFromTemplateVersionId}', 'null', false);
      END IF;
    WHEN 'activity_performance_exclusions' THEN
      _new := private.account_move_resolve(p_move,
        CASE _row ->> 'source_type' WHEN 'health_activity' THEN 'health_activities'
          WHEN 'logged_workout' THEN 'workouts' WHEN 'saker_workout' THEN 'workouts' ELSE '' END, _row ->> 'source_id');
      IF _new IS NULL THEN
        RETURN 'skipped';
      END IF;
      _row := _row || jsonb_build_object('source_id', _new);
    WHEN 'event_instances' THEN
      -- A race that is not on this server becomes the person's own, seen only by them.
      _row := (_row - ARRAY['official_event_id', 'place_id', 'duplicate_of_event_instance_id', 'approval_status', 'approved_at'])
        || jsonb_build_object('created_by_user_id', p_user, 'is_unlisted', true, 'visibility', 'unlisted', 'status', 'published',
             -- The hourly limit is for adding races by hand.
             'created_at', least(COALESCE((_row ->> 'created_at')::timestamptz, now()), now() - interval '2 days'));
    WHEN 'user_event_participations' THEN
      IF (SELECT count(*) FROM public.user_event_participations AS t
           WHERE t.user_id = p_user AND t.is_pinned_highlight AND t.deleted_at IS NULL) >= 3 THEN
        _row := _row || '{"is_pinned_highlight":false,"pin_order":null}';
      END IF;
      _row := _row || jsonb_build_object(
        'tagged_workout_ids', (SELECT COALESCE(jsonb_agg(n.id::integer), '[]') FROM (
           SELECT private.account_move_resolve(p_move, 'workouts', w.old) AS id
             FROM jsonb_array_elements_text(COALESCE(NULLIF(_row -> 'tagged_workout_ids', 'null'), '[]')) AS w(old)) AS n WHERE n.id IS NOT NULL),
        'tagged_activity_ids', (SELECT COALESCE(jsonb_agg(n.id::bigint), '[]') FROM (
           SELECT private.account_move_resolve(p_move, 'health_activities', a.old) AS id
             FROM jsonb_array_elements_text(COALESCE(NULLIF(_row -> 'tagged_activity_ids', 'null'), '[]')) AS a(old)) AS n WHERE n.id IS NOT NULL));
    WHEN 'user_posts' THEN
      -- The date a post must carry follows from what it shows, by the person's own day
      -- (user_posts_integrity_guard as of 20261223130000).
      _row := _row || jsonb_build_object('deleted', false, 'post_date', COALESCE(
        CASE _row ->> 'post_type'
          WHEN 'workout' THEN (SELECT public.health_activity_local_date(w.user_id, w.logged_at) FROM public.workouts AS w WHERE w.id = (_row ->> 'workout_id')::bigint)
          WHEN 'activity' THEN (SELECT public.health_activity_local_date(a.user_id, a.start_time) FROM public.health_activities AS a WHERE a.id = (_row ->> 'activity_id')::bigint)
          WHEN 'passport' THEN (SELECT e.date FROM public.user_event_participations AS u JOIN public.event_instances AS e ON e.id = u.event_instance_id
                                 WHERE u.id = (_row ->> 'passport_entry_id')::uuid)
        END, (_row ->> 'post_date')::date));
      -- Other people see a post, and the page may be made up: only the person's own pictures in
      -- Saker, at most five, and what a Passport card says comes from the entry itself.
      SELECT array_agg(p.ref ORDER BY p.place) INTO _images FROM (
        SELECT i.ref, min(i.place) AS place
          FROM jsonb_array_elements_text(
                 CASE WHEN jsonb_typeof(_row -> 'image_urls') = 'array' AND _row -> 'image_urls' <> '[]'
                      THEN _row -> 'image_urls' ELSE jsonb_build_array(_row -> 'image_url') END) WITH ORDINALITY AS i(ref, place)
         WHERE private.account_move_own_image(p_user, i.ref)
         GROUP BY i.ref ORDER BY min(i.place) LIMIT 5) AS p;
      _images := COALESCE(_images, '{}');
      -- Never from the future, and a pile of new posts cannot fill other people's feeds.
      _written := least(COALESCE((_row ->> 'created_at')::timestamptz, now()), now());
      IF _written > now() - interval '30 days'
         AND (SELECT count(*) FROM public.user_posts AS t
               WHERE t.user_id = p_user AND t.created_at BETWEEN _written - interval '1 day' AND _written + interval '1 day') >= 60 THEN
        _written := now() - interval '30 days';
      END IF;
      _row := _row || jsonb_build_object(
        'image_urls', to_jsonb(_images), 'image_url', _images[1],
        'media_storage_paths', to_jsonb(public.post_media_storage_paths(_images)),
        'passport_payload', CASE WHEN _row ->> 'post_type' = 'passport'
          THEN public.build_passport_post_payload((_row ->> 'passport_entry_id')::uuid) ELSE '{}' END,
        'created_at', _written,
        'updated_at', greatest(_written, least(COALESCE((_row ->> 'updated_at')::timestamptz, _written), now())));
    WHEN 'health_activity_streams' THEN
      -- The app's own way in checks the samples, which other people's phones may draw.
      IF EXISTS (SELECT 1 FROM public.health_activity_streams AS t WHERE t.activity_id = (_row ->> 'activity_id')::bigint) THEN
        RETURN 'existing';
      END IF;
      PERFORM public.save_my_activity_streams((_row ->> 'activity_id')::bigint, _row -> 'streams', _row -> 'laps');
      INSERT INTO private.account_move_ids VALUES (p_move, p_section, _old, _row ->> 'activity_id', true);
      RETURN 'added';
    WHEN 'saved_races' THEN
      -- The same cap as sync_saved_races.
      IF (SELECT count(*) FROM public.saved_races AS t WHERE t.user_id = p_user) >= 1000 THEN
        RETURN 'skipped';
      END IF;
    WHEN 'nutrition_goal_plans' THEN
      -- The old account's running plan takes over from one made at sign-up.
      IF (_row ->> 'is_active')::boolean THEN
        UPDATE public.nutrition_goal_plans AS t SET is_active = false
         WHERE t.user_id = p_user AND t.is_active
           AND (t.mode IN ('builder_static', 'builder_dynamic')) = (_row ->> 'mode' IN ('builder_static', 'builder_dynamic'));
      END IF;
    WHEN 'weight_goals' THEN
      IF (_row ->> 'is_active')::boolean THEN
        UPDATE public.weight_goals AS t SET is_active = false WHERE t.user_id = p_user AND t.is_active;
      END IF;
    WHEN 'training_programs' THEN
      IF (_row ->> 'is_active')::boolean THEN
        UPDATE public.training_programs AS t SET is_active = false WHERE t.user_id = p_user AND t.is_active;
      END IF;
    ELSE
      NULL;
  END CASE;

  -- A uuid stays the same when it is free, so ids written elsewhere keep working. Numbers are
  -- always given out by this server.
  IF p_key = 'id' THEN
    IF _old ~ '^[0-9a-f]{8}-' THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I AS t WHERE t.id = $1::uuid)', p_table) INTO _parent_created USING _old;
      IF _parent_created THEN
        _row := _row || jsonb_build_object('id', gen_random_uuid());
      END IF;
    ELSE
      _row := _row - 'id';
    END IF;
  END IF;

  SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO _columns
    FROM pg_attribute AS a
   WHERE a.attrelid = format('public.%I', p_table)::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attgenerated = '' AND _row ? a.attname::text;
  -- The daily food limit is for logging by hand, not for bringing years of it at once.
  _claims := current_setting('request.jwt.claims', true);
  IF p_section = 'food_logs' THEN
    PERFORM set_config('request.jwt.claims', (_claims::jsonb || '{"role":"account_move"}')::text, true);
  END IF;
  _new := NULL;
  EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1) RETURNING %3$I::text',
    p_table, _columns, p_key) INTO _new USING _row;
  IF p_section = 'food_logs' THEN
    PERFORM set_config('request.jwt.claims', _claims, true);
  END IF;
  IF _new IS NULL THEN
    RETURN 'existing';
  END IF;
  INSERT INTO private.account_move_ids VALUES (p_move, p_section, _old, _new, true);
  RETURN 'added';
END;
$function$;

CREATE OR REPLACE FUNCTION private.ai_decide(
  p_user_id uuid, p_model text, p_worst_micro bigint, p_daily_budget_micro bigint,
  p_now timestamptz)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
DECLARE
  v_day date := (p_now AT TIME ZONE 'UTC')::date;
  v_month date := pg_catalog.date_trunc('month', p_now AT TIME ZONE 'UTC')::date;
  v_limits record;
  v_global bigint;
  v_month_committed bigint;
  v_day_committed bigint;
BEGIN
  SELECT * INTO v_limits FROM private.ai_allowance_limits();
  v_global := COALESCE((SELECT g.cost_micro_usd FROM private.ai_global_daily_spend AS g
      WHERE g.day = v_day), 0)
    + COALESCE((SELECT sum(r.reserved_micro_usd) FROM private.ai_reservations AS r
      WHERE r.day = v_day), 0);
  IF v_global + p_worst_micro > p_daily_budget_micro THEN
    RETURN 'service_budget_reached';
  END IF;

  v_month_committed := COALESCE((SELECT sum(l.cost_micro_usd) FROM private.ai_usage_ledger AS l
      WHERE l.user_id = p_user_id AND l.month = v_month), 0)
    + COALESCE((SELECT sum(r.reserved_micro_usd) FROM private.ai_reservations AS r
      WHERE r.user_id = p_user_id AND r.month = v_month), 0);
  v_day_committed := COALESCE((SELECT d.cost_micro_usd FROM private.ai_user_daily_spend AS d
      WHERE d.user_id = p_user_id AND d.day = v_day), 0)
    + COALESCE((SELECT sum(r.reserved_micro_usd) FROM private.ai_reservations AS r
      WHERE r.user_id = p_user_id AND r.day = v_day), 0);

  -- One account can use a quarter of the service's day (always at least the daily amount), so
  -- a few heavy accounts cannot pause built-in AI for everyone. Counted before this request,
  -- so the first one always fits.
  IF v_day_committed >= greatest(v_limits.daily_micro, p_daily_budget_micro / 4) THEN
    RETURN 'allowance_exhausted';
  END IF;

  IF p_model = 'claude-sonnet-5-5' THEN
    IF v_month_committed + p_worst_micro > v_limits.full_month_micro THEN
      RETURN CASE
        WHEN v_month_committed >= v_limits.hard_month_micro
             AND v_day_committed >= v_limits.daily_micro THEN 'allowance_exhausted'
        ELSE 'allowance_sonnet_exhausted' END;
    END IF;
  ELSIF v_month_committed + p_worst_micro > v_limits.hard_month_micro
        AND v_day_committed + p_worst_micro > v_limits.daily_micro THEN
    -- Room is left this month or today, just not enough for this request.
    RETURN CASE
      WHEN v_month_committed < v_limits.hard_month_micro
           OR v_day_committed < v_limits.daily_micro THEN 'allowance_request_too_large'
      ELSE 'allowance_exhausted' END;
  END IF;
  RETURN 'ok';
END;
$function$;

CREATE OR REPLACE FUNCTION public.invite_to_club(p_club_id uuid, p_username text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text := private.club_require_role(p_club_id, v_caller, ARRAY['owner', 'moderator']);
  v_target uuid;
BEGIN
  SELECT p.id INTO v_target FROM public.user_profiles AS p
   WHERE pg_catalog.lower(p.username) = pg_catalog.lower(pg_catalog.btrim(coalesce(p_username, '')))
     AND pg_catalog.btrim(coalesce(p_username, '')) <> '';
  IF v_target IS NULL OR v_target = v_caller
     OR NOT private.club_subject_visible(v_caller, v_target)
     OR private.club_user_is_remote(v_target) THEN
    RAISE EXCEPTION 'No one with that username can be invited.' USING ERRCODE = 'P0002', HINT = 'club_user_not_found';
  END IF;
  IF private.club_role(p_club_id, v_target) IS NOT NULL THEN
    RAISE EXCEPTION 'Already a member.' USING ERRCODE = '55000', HINT = 'club_already_member';
  END IF;
  IF (SELECT count(*) FROM public.club_join_requests AS r WHERE r.club_id = p_club_id AND r.kind = 'invite') >= 100 THEN
    RAISE EXCEPTION 'Too many open invites.' USING ERRCODE = '54000', HINT = 'club_invite_limit';
  END IF;
  IF (SELECT count(*) FROM public.club_audit_log AS a
       WHERE a.club_id = p_club_id AND a.action = 'invited'
         AND a.created_at > pg_catalog.now() - interval '1 day') >= 30 THEN
    RAISE EXCEPTION 'Too many invites today.' USING ERRCODE = '54000', HINT = 'club_invite_rate';
  END IF;
  -- An invite lifts a ban, by the same rule as unban: a moderator cannot lift the owner's.
  IF v_role <> 'owner' AND EXISTS (
       SELECT 1 FROM public.club_bans AS b
        WHERE b.club_id = p_club_id AND b.user_id = v_target
          AND (b.banned_by IS NULL
               OR coalesce(private.club_role(p_club_id, b.banned_by), '') NOT IN ('moderator'))) THEN
    RAISE EXCEPTION 'Not allowed.' USING ERRCODE = '42501', HINT = 'club_not_allowed';
  END IF;
  -- An open request becomes an approved invite.
  DELETE FROM public.club_bans AS b WHERE b.club_id = p_club_id AND b.user_id = v_target;
  INSERT INTO public.club_join_requests (club_id, user_id, kind, invited_by)
  VALUES (p_club_id, v_target, 'invite', v_caller)
  ON CONFLICT (club_id, user_id) DO UPDATE SET kind = 'invite', invited_by = excluded.invited_by;
  PERFORM private.club_log(p_club_id, v_caller, 'invited', v_target, NULL, '{}'::jsonb);
  RETURN jsonb_build_object('schema_version', 1, 'club_id', p_club_id, 'invited', private.club_person(v_target));
END;
$function$;

-- The username a pending Garmin link belongs to ('' without one); null when there is no such link.
CREATE FUNCTION saker_semantic.garmin_link_account(p_state_hash text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM private.saker_garmin_require_api_role();
  RETURN (SELECT COALESCE(p.username, '') FROM private.garmin_oauth_states AS s
            LEFT JOIN public.user_profiles AS p ON p.id = s.user_id
           WHERE s.state_hash = p_state_hash AND s.expires_at >= pg_catalog.now());
END;
$function$;
REVOKE ALL ON FUNCTION saker_semantic.garmin_link_account(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION saker_semantic.garmin_link_account(text) TO saker_semantic;

COMMIT;
