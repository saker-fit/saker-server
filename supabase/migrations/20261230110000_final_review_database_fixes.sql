-- Forward only. Database fixes from the final review before release 1.1.0:
--   1. The server alone hands out numbered row ids to the apps.
--   2. Food flags and equipment brands are written by server functions only.
--   3. The 30 days between username changes can't be reset by the account.
--   4. Uploaded files have a name that every part of Saker can also delete.
--   5. Own-only tables get the same account check as every other table.
--   6. Deleting an account also works for someone who edited builder templates, and leaves no
--      trace of it in other people's rate-limit rows.
--   7. Liking a post again within a day shows in the list but does not buzz the phone again.
--   8. Reporting the same thing again is written to the moderation log once a day.
--   9. Someone else's monthly total covers the month in their own time zone.
--  10. The list of blocked people hides the name of someone who has blocked you too.
--  11. A program that sets nutrition targets needs permission for nutrition.
-- No column or stored row changes. Older apps and servers keep working.
-- Test: scripts/release/supabase_final_review_matrix.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. and 2. Row ids ------------------------------------------------------------------------------
-- No app or website writes these two tables; public.flag_food_item and the account move do.
REVOKE INSERT, UPDATE, DELETE ON public.food_cache_flags FROM anon, authenticated;
DROP POLICY IF EXISTS fcf_insert ON public.food_cache_flags;
REVOKE INSERT, UPDATE, DELETE ON public.equipment_brands FROM anon, authenticated;
DROP POLICY IF EXISTS eb_insert ON public.equipment_brands;
DROP POLICY IF EXISTS eb_update ON public.equipment_brands;
DROP POLICY IF EXISTS eb_delete ON public.equipment_brands;

-- An id sent by an app is replaced, not refused, so a save that includes one still works.
-- The triggers fire for the API roles only: saves through definer functions cost nothing extra.
CREATE FUNCTION private.saker_server_row_id()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.id := OLD.id;
  ELSE
    NEW.id := pg_catalog.nextval(TG_ARGV[0]::pg_catalog.regclass);
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_server_row_id() FROM PUBLIC, anon, authenticated, service_role;

-- Every table an app can add rows to whose id comes from a sequence and could be sent along.
-- GENERATED ALWAYS ids are safe already. Locked in the order the sync writers use.
DO $row_ids$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT c.oid::regclass AS tbl, pg_get_serial_sequence(c.oid::regclass::text, 'id') AS seq
      FROM pg_class AS c
      JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'id' AND NOT a.attisdropped
      LEFT JOIN pg_attrdef AS d ON d.adrelid = c.oid AND d.adnum = a.attnum
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
       AND (a.attidentity = 'd' OR pg_get_expr(d.adbin, d.adrelid) LIKE 'nextval(%')
       AND (has_column_privilege('authenticated', c.oid, a.attnum, 'INSERT')
            OR has_column_privilege('authenticated', c.oid, a.attnum, 'UPDATE'))
     ORDER BY array_position(private.saker_table_barrier_order(), c.relname::text) NULLS LAST, 1
  LOOP
    IF t.seq IS NULL THEN RAISE EXCEPTION 'No sequence belongs to %.id', t.tbl; END IF;
    EXECUTE format('CREATE TRIGGER aa_saker_server_row_id_insert BEFORE INSERT ON %s FOR EACH ROW '
      'WHEN (current_user IN (''authenticated'', ''anon'')) EXECUTE FUNCTION private.saker_server_row_id(%L)', t.tbl, t.seq);
    EXECUTE format('CREATE TRIGGER aa_saker_server_row_id_update BEFORE UPDATE OF id ON %s FOR EACH ROW '
      'WHEN (current_user IN (''authenticated'', ''anon'') AND NEW.id IS DISTINCT FROM OLD.id) '
      'EXECUTE FUNCTION private.saker_server_row_id()', t.tbl);
  END LOOP;
END;
$row_ids$;

-- 3. Username changes ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enforce_username_cooldown()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
BEGIN
  -- The time of the last change is Saker's to write, not the account's.
  IF current_user IN ('authenticated', 'anon') THEN
    NEW.last_username_change := OLD.last_username_change;
  END IF;
  -- Only fire when username actually changes
  IF NEW.username IS DISTINCT FROM OLD.username THEN
    -- Allow setting username for the first time (OLD.username IS NULL)
    IF OLD.username IS NOT NULL THEN
      -- Enforce 30-day cooldown
      IF OLD.last_username_change IS NOT NULL
         AND OLD.last_username_change > now() - interval '30 days' THEN
        RAISE EXCEPTION 'Username can only be changed once every 30 days. Next change available after %',
          (OLD.last_username_change + interval '30 days')::date;
      END IF;
    END IF;
    -- Stamp the change time
    NEW.last_username_change := now();
  END IF;
  RETURN NEW;
END;
$function$;

-- Deleting and adding the profile again would start the 30 days over. No app deletes a profile:
-- it goes with the account.
REVOKE DELETE ON public.user_profiles FROM anon, authenticated;
DROP POLICY IF EXISTS user_profiles_delete_own ON public.user_profiles;

-- 4. File names ----------------------------------------------------------------------------------
-- Account deletion refuses a name with an empty, "." or ".." part, or a backslash. Holds for every
-- bucket, also one added later.
CREATE POLICY saker_plain_object_name_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (name !~ '(^|/)[.]{0,2}(/|$)' AND strpos(name, chr(92)) = 0);
CREATE POLICY saker_plain_object_name_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (true) WITH CHECK (name !~ '(^|/)[.]{0,2}(/|$)' AND strpos(name, chr(92)) = 0);

-- 5. Account check on own-only tables ------------------------------------------------------------
DO $live$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['activity_gear', 'body_measurements', 'garmin_daily_metrics', 'gear_items',
    'health_activity_streams', 'progress_photos', 'push_devices', 'push_preferences', 'race_day_claims',
    'race_day_kits', 'saved_races'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS saker_live_account ON public.%I', t);
    EXECUTE format('CREATE POLICY saker_live_account ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
      'USING ((SELECT public.saker_account_access_allowed())) '
      'WITH CHECK ((SELECT public.saker_account_access_allowed()))', t);
  END LOOP;
END;
$live$;

-- 6. Account deletion and builder templates ------------------------------------------------------
-- A saved version still never changes. Two things may happen to it: it goes with its owner's
-- account, and its links to a deleted account or template are cleared.
CREATE OR REPLACE FUNCTION public.prevent_template_version_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public', 'extensions' AS $function$
declare
  links constant text[] := array['created_by_user_id', 'duplicated_from_template_id', 'duplicated_from_version_id'];
begin
  if tg_op = 'DELETE' then
    if current_setting('app.account_deletion', true) = 'on' then
      return old;
    end if;
  elsif (new.created_by_user_id is null or new.created_by_user_id = old.created_by_user_id)
    and (new.duplicated_from_template_id is null or new.duplicated_from_template_id = old.duplicated_from_template_id)
    and (new.duplicated_from_version_id is null or new.duplicated_from_version_id = old.duplicated_from_version_id)
    and to_jsonb(new) - links = to_jsonb(old) - links then
    return new;
  end if;
  raise exception 'template_versions are immutable';
end;
$function$;

-- A session's own copy of the workout stays; only the pointer to the template goes.
CREATE FUNCTION private.saker_forget_template_source(p_snapshot jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT jsonb_set(jsonb_set(jsonb_set(p_snapshot,
    '{provenance,sourceTemplateId}', 'null', false),
    '{provenance,sourceTemplateVersionId}', 'null', false),
    '{provenance,detachedFromTemplateVersionId}', 'null', false);
$function$;
REVOKE ALL ON FUNCTION private.saker_forget_template_source(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.saker_delete_account_templates(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_owned uuid[] := ARRAY(SELECT t.id FROM public.templates AS t WHERE t.owner_user_id = p_user_id);
  v_versions uuid[] := ARRAY(SELECT v.id FROM public.template_versions AS v WHERE v.template_id = ANY (v_owned));
  v_sessions integer;
  v_deleted_versions integer := 0;
  v_deleted_templates integer := 0;
BEGIN
  PERFORM set_config('app.account_deletion', 'on', true);
  DELETE FROM public.workout_sessions WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_sessions = ROW_COUNT;

  IF cardinality(v_owned) > 0 THEN
    -- Sessions of other people that started from one of these templates stay as they are.
    UPDATE public.plan_sessions
       SET source_template_id = NULL, source_template_version_id = NULL, detached_from_template_version_id = NULL,
           session_snapshot = private.saker_forget_template_source(session_snapshot)
     WHERE source_template_id = ANY (v_owned) OR detached_from_template_version_id = ANY (v_versions);
    UPDATE public.planned_workouts
       SET source_template_id = NULL, source_template_version_id = NULL,
           session_snapshot = private.saker_forget_template_source(session_snapshot)
     WHERE source_template_id = ANY (v_owned);
    UPDATE public.workout_sessions
       SET source_template_id = NULL, source_template_version_id = NULL,
           start_snapshot = private.saker_forget_template_source(start_snapshot)
     WHERE source_template_id = ANY (v_owned);
    UPDATE public.template_versions
       SET duplicated_from_template_id = NULL, duplicated_from_version_id = NULL
     WHERE duplicated_from_template_id = ANY (v_owned);

    UPDATE public.templates SET latest_version_id = NULL WHERE id = ANY (v_owned);
    DELETE FROM public.template_versions WHERE template_id = ANY (v_owned);
    GET DIAGNOSTICS v_deleted_versions = ROW_COUNT;
    DELETE FROM public.templates WHERE id = ANY (v_owned);
    GET DIAGNOSTICS v_deleted_templates = ROW_COUNT;
  END IF;

  UPDATE public.template_versions SET created_by_user_id = NULL WHERE created_by_user_id = p_user_id;
  RETURN jsonb_build_object('workout_sessions', v_sessions, 'template_versions', v_deleted_versions,
                            'templates', v_deleted_templates);
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_delete_account_templates(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.delete_account_owned_data(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '30s'
AS $function$
DECLARE
 v_progression jsonb;
 v_food jsonb;
 v_result jsonb;
 v_food_requests integer;
 v_food_rate_events integer;
 v_social_events integer;
 v_arena jsonb;
 v_templates jsonb;
BEGIN
 PERFORM 1 FROM auth.users AS account WHERE account.id=p_user_id FOR UPDATE;
 -- Round 6 (OPF-02): an account holding the admin role is never deleted (its audit trail and
 -- the only admin must not disappear); remove the role first. Raised before anything else.
 PERFORM private.saker_refuse_admin_account_deletion(p_user_id);
 -- Round 6 (OPF-01): a socially suspended account leaves a keyed hash of its email, so a new
 -- account with the same address is flagged (suspended) for the rest of the period.
 PERFORM private.saker_record_deleted_suspended_identity(p_user_id);
 IF EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones t JOIN private.saker_publication_actors a ON a.actor_id=t.local_actor WHERE a.owner_id=p_user_id)
  AND EXISTS(SELECT 1 FROM private.saker_federation_jobs j JOIN private.saker_publication_actors a ON a.actor_id=j.local_actor WHERE a.owner_id=p_user_id AND j.state IN('queued','leased'))THEN
  RAISE EXCEPTION 'Federation erasure is still delivering its tombstones.' USING ERRCODE='55000';
 END IF;
 -- Round 5 (DBF5-02 / D5-01): the canonical barrier order (private.saker_table_barrier_order(),
 -- the push order): nutrition, weight, water, then the training tables as in
 -- private.saker_planner_lock_tables().
 LOCK TABLE public.food_logs,public.fasting_sessions,public.recipes,public.custom_foods,
  public.library_favorites,public.nutrition_goal_plans,public.nutrition_checkins,
  public.nutrition_goal_preferences,public.tdee_excluded_days,public.recipe_ingredients,
  public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.water_logs IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.routines,public.routine_exercises,public.routine_sets IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.training_programs IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.planned_workouts IN EXCLUSIVE MODE;
 LOCK TABLE public.planned_workout_exercises,public.planned_workout_sets,public.planned_workout_steps,
   public.planned_recovery_sessions,public.recovery_sessions IN SHARE ROW EXCLUSIVE MODE;
 LOCK TABLE public.health_activities IN EXCLUSIVE MODE;
 LOCK TABLE public.workouts,public.workout_exercises,public.exercise_sets IN SHARE ROW EXCLUSIVE MODE;
 PERFORM private.saker_publication_purge_reports(p_user_id);
 PERFORM private.saker_actor_card_purge(p_user_id);
 v_progression := private.progression_purge_user(p_user_id);
 v_food := private.saker_unlink_account_food_data(p_user_id);
 v_result := private.saker_sync_delete_account_owned_data_core(p_user_id);
 -- Food-log idempotency copies and rate-limit timestamps have no foreign key
 -- to the account, so remove them explicitly (security review SE-02).
 DELETE FROM public.food_log_client_requests WHERE user_id = p_user_id;
 GET DIAGNOSTICS v_food_requests = ROW_COUNT;
 DELETE FROM public.food_log_rate_limit_events WHERE user_id = p_user_id;
 GET DIAGNOSTICS v_food_rate_events = ROW_COUNT;
 -- Their own rate-limit rows go with the account row. Other people's rows can name the account too.
 DELETE FROM private.social_rate_events WHERE subject_id = p_user_id;
 GET DIAGNOSTICS v_social_events = ROW_COUNT;
 -- Arena rows reference the account with ON DELETE SET NULL, so they would outlive
 -- it (round 2, BE2-03).
 v_arena := private.saker_delete_account_arena_data(p_user_id);
 -- Template versions can't be changed, which would stop the account row itself from going.
 v_templates := private.saker_delete_account_templates(p_user_id);
 IF jsonb_typeof(v_result -> 'explicitly_deleted') = 'object' THEN
  v_result := jsonb_set(v_result, '{explicitly_deleted}', (v_result -> 'explicitly_deleted')
    || jsonb_build_object('food_log_client_requests', v_food_requests,
                          'food_log_rate_limit_events', v_food_rate_events,
                          'social_rate_events', v_social_events)
    || v_arena || v_templates);
 END IF;
 -- Source deletes above may have re-enqueued (or recorded a failed
 -- enqueue); drop those rows again.
 DELETE FROM private.progression_recompute_queue WHERE user_id = p_user_id;
 DELETE FROM private.progression_enqueue_misses WHERE user_id = p_user_id;
 IF jsonb_typeof(v_result) = 'object' THEN
  RETURN v_result || jsonb_build_object('progression', v_progression, 'shared_food', v_food);
 END IF;
 RETURN v_result;
END $function$;

-- 7. Likes ---------------------------------------------------------------------------------------
ALTER TABLE private.social_rate_events DROP CONSTRAINT IF EXISTS social_rate_events_action_check;
ALTER TABLE private.social_rate_events ADD CONSTRAINT social_rate_events_action_check
  CHECK (action = ANY (ARRAY['medal_member_event', 'comment', 'follow', 'like', 'post', 'follow_notification',
    'like_notification', 'food_cache_update', 'race_add', 'medal_request', 'user_search', 'arena_code', 'sync_push',
    'sync_pull', 'sync_reconcile', 'planner_write', 'recovery_write', 'nutrition_import', 'connect_activity']));

-- Adds the notification. The first one for this post or comment in 24 hours also goes to the phone.
CREATE FUNCTION private.saker_notify_like(
  p_owner uuid, p_actor uuid, p_type text, p_post uuid, p_subject uuid, p_what text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_notification uuid;
BEGIN
  -- One at a time per person who likes, so two taps at once count as one.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('saker_like_notification'), pg_catalog.hashtext(p_actor::text));

  INSERT INTO public.notifications (user_id, type, actor_id, reference_id, message)
  VALUES (p_owner, p_type, p_actor, p_post::text,
          (SELECT coalesce(display_name, username, 'Someone') FROM public.user_profiles WHERE id = p_actor)
            || ' liked your ' || p_what)
  RETURNING id INTO v_notification;

  IF EXISTS (SELECT 1 FROM private.social_rate_events AS e
              WHERE e.user_id = p_actor AND e.action = 'like_notification' AND e.subject_id = p_subject
                AND e.created_at > clock_timestamp() - interval '24 hours') THEN
    DELETE FROM private.push_deliveries WHERE notification_id = v_notification;
  ELSE
    INSERT INTO private.social_rate_events (user_id, action, subject_id)
    VALUES (p_actor, 'like_notification', p_subject);
    PERFORM private.saker_prune_social_rate_events(p_actor, 'like_notification');
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_notify_like(uuid, uuid, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.like_post(target_post_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _post_owner UUID;
  _inserted INT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT public._can_interact_with_post(_caller, target_post_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  SELECT up.user_id
    INTO _post_owner
    FROM public.user_posts up
   WHERE up.id = target_post_id
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false;

  IF _post_owner IS NULL THEN
    RAISE EXCEPTION 'Post not found';
  END IF;

  INSERT INTO public.post_likes (post_id, user_id)
  VALUES (target_post_id, _caller)
  ON CONFLICT (post_id, user_id) DO NOTHING;
  GET DIAGNOSTICS _inserted = ROW_COUNT;

  -- Round 2: one notification per like; re-liking does not notify again while an
  -- unread notification for the same like exists.
  IF _inserted > 0 AND _caller != _post_owner
     AND NOT EXISTS (
       SELECT 1 FROM public.notifications AS n
        WHERE n.user_id = _post_owner AND n.type = 'like' AND n.actor_id = _caller
          AND n.reference_id = target_post_id::text AND n.read IS NOT TRUE) THEN
    PERFORM private.saker_notify_like(_post_owner, _caller, 'like', target_post_id, target_post_id, 'post');
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.like_comment(p_comment_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _comment RECORD;
  _inserted INT;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  PERFORM public._assert_social_account_not_suspended(_caller);

  SELECT c.id, c.user_id, c.post_id
    INTO _comment
    FROM public.post_comments c
   WHERE c.id = p_comment_id
     AND public._can_view_comment(_caller, c.id);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Comment not found';
  END IF;

  IF NOT public._can_interact_with_post(_caller, _comment.post_id) THEN
    RAISE EXCEPTION 'Access denied';
  END IF;

  INSERT INTO public.comment_likes (comment_id, user_id)
  VALUES (p_comment_id, _caller)
  ON CONFLICT (comment_id, user_id) DO NOTHING;
  GET DIAGNOSTICS _inserted = ROW_COUNT;

  -- Round 2: one notification per comment like (see like_post).
  IF _inserted > 0 AND _caller != _comment.user_id
     AND NOT EXISTS (
       SELECT 1 FROM public.notifications AS n
        WHERE n.user_id = _comment.user_id AND n.type = 'comment_like' AND n.actor_id = _caller
          AND n.reference_id = _comment.post_id::text AND n.read IS NOT TRUE) THEN
    PERFORM private.saker_notify_like(_comment.user_id, _caller, 'comment_like', _comment.post_id, p_comment_id, 'comment');
  END IF;
END;
$function$;

-- 8. Repeated reports ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.submit_content_report(p_target_type text, p_target_id uuid, p_reason text, p_note text DEFAULT NULL::text)
 RETURNS TABLE(report_id uuid, status text, created boolean, already_reported boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _target_type TEXT := public._normalize_content_report_target_type(p_target_type);
  _reason TEXT := public._normalize_content_report_reason(p_reason);
  _note TEXT := public._normalize_content_report_note(p_note);
  _target_owner_user_id UUID;
  _target_preview_snapshot JSONB := '{}'::jsonb;
  _existing_report_id UUID;
  _existing_status TEXT;
  _daily_limit CONSTANT INT := 20;
  _burst_limit CONSTANT INT := 5;
  _burst_window INTERVAL := interval '10 minutes';
  _daily_count INT := 0;
  _burst_count INT := 0;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_target_id IS NULL THEN
    RAISE EXCEPTION 'Report target is required';
  END IF;

  SELECT cr.id, cr.status, cr.target_owner_user_id
    INTO _existing_report_id, _existing_status, _target_owner_user_id
    FROM public.content_reports cr
   WHERE cr.reporter_user_id = _caller
     AND cr.target_type = _target_type
     AND cr.target_id = p_target_id
     AND cr.status IN ('open', 'under_review')
   ORDER BY cr.created_at DESC, cr.id DESC
   LIMIT 1;

  IF _existing_report_id IS NOT NULL THEN
    -- The answer is the same every time; the log keeps one line a day.
    IF NOT EXISTS (
      SELECT 1 FROM public.moderation_action_log AS l
       WHERE l.report_id = _existing_report_id
         AND l.event_type = 'duplicate_report_returned'
         AND l.created_at > now() - interval '1 day') THEN
      PERFORM public._insert_moderation_action_log(
        _existing_report_id,
        _caller,
        'reporter',
        'duplicate_report_returned',
        _target_type,
        p_target_id,
        _target_owner_user_id,
        jsonb_build_object(
          'reason', _reason,
          'note_present', _note IS NOT NULL
        )
      );
    END IF;

    RETURN QUERY
    SELECT _existing_report_id, _existing_status, false, true;
    RETURN;
  END IF;

  SELECT count(*)::INT
    INTO _daily_count
    FROM public.content_reports cr
   WHERE cr.reporter_user_id = _caller
     AND cr.created_at >= now() - interval '1 day';

  IF _daily_count >= _daily_limit THEN
    RAISE EXCEPTION 'Daily report limit reached';
  END IF;

  SELECT count(*)::INT
    INTO _burst_count
    FROM public.content_reports cr
   WHERE cr.reporter_user_id = _caller
     AND cr.created_at >= now() - _burst_window;

  IF _burst_count >= _burst_limit THEN
    RAISE EXCEPTION 'Too many reports submitted in a short period';
  END IF;

  IF _target_type = 'post' THEN
    SELECT
      up.user_id,
      jsonb_build_object(
        'post_id', up.id,
        'author_id', up.user_id,
        'author_username', prof.username,
        'author_display_name', prof.display_name,
        'post_type', up.post_type,
        'post_date', up.post_date,
        'caption', left(COALESCE(up.caption, ''), 280),
        'image_url', up.image_url
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.user_posts up
      JOIN public.user_profiles prof ON prof.id = up.user_id
     WHERE up.id = p_target_id
       AND COALESCE(up.deleted, false) = false
       AND public._can_view_post(_caller, up.id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Post not found or not visible';
    END IF;
  ELSIF _target_type = 'comment' THEN
    SELECT
      pc.user_id,
      jsonb_build_object(
        'comment_id', pc.id,
        'post_id', pc.post_id,
        'author_id', pc.user_id,
        'author_username', prof.username,
        'author_display_name', prof.display_name,
        'parent_comment_id', pc.parent_comment_id,
        'body_excerpt', left(pc.body, 280),
        'created_at', pc.created_at
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.post_comments pc
      JOIN public.user_profiles prof ON prof.id = pc.user_id
     WHERE pc.id = p_target_id
       AND public._can_view_reportable_comment(_caller, pc.id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Comment not found or not visible';
    END IF;
  -- Clubs v1: a club's name and description, reported by someone who can see the club.
  ELSIF _target_type = 'club' THEN
    SELECT
      private.club_owner(c.id),
      jsonb_build_object(
        'club_id', c.id,
        'name', c.name,
        'description_excerpt', left(c.description, 500),
        'visibility', c.visibility,
        'owner_id', private.club_owner(c.id),
        'member_count', (SELECT count(*) FROM public.club_members m WHERE m.club_id = c.id)
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.clubs c
     WHERE c.id = p_target_id
       AND private.club_can_view(c.id, _caller);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Club not found or not visible';
    END IF;
  -- An event someone added and made public.
  ELSIF _target_type = 'member_event' THEN
    SELECT
      ei.created_by_user_id,
      jsonb_build_object(
        'event_id', ei.id,
        'name', ei.name,
        'date', ei.date,
        'location', ei.location_string,
        'sport_key', ei.sport_key,
        'official_url', ei.official_url
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.event_instances ei
     WHERE ei.id = p_target_id
       AND ei.place_id IS NOT NULL
       AND ei.approval_status = 'approved'
       AND ei.duplicate_of_event_instance_id IS NULL;

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Event not found or not visible';
    END IF;
  -- Clubs v1: a club post, reported by a member who can see it.
  ELSIF _target_type = 'club_post' THEN
    SELECT
      cp.author_id,
      jsonb_build_object(
        'club_post_id', cp.id,
        'club_id', cp.club_id,
        'club_name', c.name,
        'author_id', cp.author_id,
        'author_username', prof.username,
        'author_display_name', prof.display_name,
        'body_excerpt', left(cp.body, 500),
        'created_at', cp.created_at
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.club_posts cp
      JOIN public.clubs c ON c.id = cp.club_id
      LEFT JOIN public.user_profiles prof ON prof.id = cp.author_id
     WHERE cp.id = p_target_id
       AND cp.deleted_at IS NULL
       AND cp.removed_at IS NULL
       AND NOT cp.moderation_hidden
       AND NOT c.moderation_hidden
       AND private.club_role(cp.club_id, _caller) IS NOT NULL
       AND private.club_subject_visible(_caller, cp.author_id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Club post not found or not visible';
    END IF;
  ELSE
    SELECT
      prof.id,
      jsonb_build_object(
        'user_id', prof.id,
        'username', prof.username,
        'display_name', prof.display_name,
        'avatar_url', prof.avatar_url,
        'bio_excerpt', left(COALESCE(prof.bio, ''), 280),
        'is_public', prof.is_public
      )
      INTO _target_owner_user_id, _target_preview_snapshot
      FROM public.user_profiles prof
     WHERE prof.id = p_target_id
       AND public._can_see_user(_caller, prof.id);

    IF _target_owner_user_id IS NULL THEN
      RAISE EXCEPTION 'Profile not found or not visible';
    END IF;
  END IF;

  IF _caller = _target_owner_user_id THEN
    RAISE EXCEPTION 'Cannot report your own content';
  END IF;

  BEGIN
    INSERT INTO public.content_reports (
      reporter_user_id,
      target_type,
      target_id,
      target_owner_user_id,
      reason,
      reporter_note,
      target_preview_snapshot
    )
    VALUES (
      _caller,
      _target_type,
      p_target_id,
      _target_owner_user_id,
      _reason,
      _note,
      _target_preview_snapshot
    )
    RETURNING content_reports.id, content_reports.status
      INTO report_id, status;
  EXCEPTION
    WHEN unique_violation THEN
      SELECT cr.id, cr.status
        INTO report_id, status
        FROM public.content_reports cr
       WHERE cr.reporter_user_id = _caller
         AND cr.target_type = _target_type
         AND cr.target_id = p_target_id
         AND cr.status IN ('open', 'under_review')
       ORDER BY cr.created_at DESC, cr.id DESC
       LIMIT 1;

      IF report_id IS NULL THEN
        RAISE;
      END IF;

      PERFORM public._insert_moderation_action_log(
        report_id,
        _caller,
        'reporter',
        'duplicate_report_returned',
        _target_type,
        p_target_id,
        _target_owner_user_id,
        jsonb_build_object(
          'reason', _reason,
          'note_present', _note IS NOT NULL,
          'race_recovered', true
        )
      );

      RETURN QUERY
      SELECT report_id, status, false, true;
      RETURN;
  END;

  PERFORM public._insert_moderation_action_log(
    report_id,
    _caller,
    'reporter',
    'report_submitted',
    _target_type,
    p_target_id,
    _target_owner_user_id,
    jsonb_build_object(
      'reason', _reason,
      'note_present', _note IS NOT NULL,
      'snapshot_keys', (
        SELECT COALESCE(jsonb_agg(snapshot_key.key ORDER BY snapshot_key.key), '[]'::jsonb)
          FROM jsonb_object_keys(_target_preview_snapshot) AS snapshot_key(key)
      )
    )
  );

  RETURN QUERY
  SELECT report_id, status, true, false;
END;
$function$;

-- 9. Other people's monthly totals ---------------------------------------------------------------
-- The caller picks the day starts for their own number only. Everyone else is counted over the
-- month they see themselves, so their total can't be asked for over a shifted month.
CREATE FUNCTION private.challenge_member_day_starts(p_user uuid, p_period_start date)
RETURNS timestamptz[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT array_agg((p_period_start + g.n)::timestamp AT TIME ZONE z.name ORDER BY g.n)
    FROM (SELECT private.progression_user_timezone(p_user) AS name) AS z,
         generate_series(0, (p_period_start + interval '1 month')::date - p_period_start) AS g(n);
$function$;
REVOKE ALL ON FUNCTION private.challenge_member_day_starts(uuid, date) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_challenges(p_period_start date, p_day_starts timestamp with time zone[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_items jsonb;
BEGIN
  IF v_caller IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.challenge_check_window(p_period_start, p_day_starts);

  WITH defs AS (
    SELECT c.*, mine.show_to_followers AS my_show, (mine.user_id IS NOT NULL) AS joined
      FROM public.challenges AS c
      LEFT JOIN public.challenge_participants AS mine
        ON mine.challenge_id = c.id AND mine.period_start = p_period_start AND mine.user_id = v_caller
     WHERE c.active
  ),
  items AS (
    SELECT d.*,
           CASE WHEN d.joined
                THEN private.challenge_progress(v_caller, d.metric, d.sport, p_day_starts) END AS progress
      FROM defs AS d
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id,
           'cadence', i.cadence,
           'metric', i.metric,
           'sport', i.sport,
           'target', i.target,
           'joined', i.joined,
           'show_to_followers', coalesce(i.my_show, true),
           'progress', i.progress,
           'completed', coalesce(i.progress >= i.target, false),
           'leaderboard', CASE WHEN i.joined THEN (
             SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'rank', ranked.rank,
                      'user_id', ranked.user_id,
                      'display_name', coalesce(nullif(pg_catalog.btrim(profile.display_name), ''),
                                               profile.username, 'Athlete'),
                      'username', profile.username,
                      'avatar_url', profile.avatar_url,
                      'progress', ranked.progress,
                      'is_self', ranked.user_id = v_caller) ORDER BY ranked.rank), '[]'::jsonb)
               FROM (
                 SELECT scored.*,
                        row_number() OVER (ORDER BY scored.progress DESC, scored.joined_at, scored.user_id) AS rank
                   FROM (
                     SELECT p.user_id, p.joined_at,
                            CASE WHEN p.user_id = v_caller THEN i.progress
                                 ELSE private.challenge_progress(p.user_id, i.metric, i.sport,
                                        private.challenge_member_day_starts(p.user_id, p_period_start)) END
                              AS progress
                       FROM (
                         -- Only the caller and people the caller follows can appear, so start
                         -- from the follow list instead of every participant of the challenge.
                         SELECT v_caller AS user_id
                         UNION
                         SELECT f.following_id
                           FROM public.user_follows AS f
                          WHERE f.follower_id = v_caller AND f.status = 'accepted'
                       ) AS who
                       JOIN public.challenge_participants AS p
                         ON p.user_id = who.user_id
                        AND p.challenge_id = i.id
                        AND p.period_start = p_period_start
                      WHERE p.user_id = v_caller
                         OR (p.show_to_followers
                             AND private.challenge_participant_visible(v_caller, p.user_id, i.metric))
                   ) AS scored
               ) AS ranked
               LEFT JOIN public.user_profiles AS profile ON profile.id = ranked.user_id
              -- The top 50, plus the caller wherever they rank.
              WHERE ranked.rank <= 50 OR ranked.user_id = v_caller
           ) END
         ) ORDER BY i.sort_order, i.id), '[]'::jsonb)
    INTO v_items
    FROM items AS i;

  RETURN jsonb_build_object(
    'schema_version', 1,
    'period_start', p_period_start,
    'challenges', v_items);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_club(p_club_id uuid, p_period_start date, p_day_starts timestamp with time zone[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_caller uuid := private.club_require_caller();
  v_role text;
  v_club jsonb;
  v_membership jsonb;
  v_challenges jsonb := NULL;
  v_hidden boolean;
  v_count_remote boolean;
  -- CHANGED: the caller is a member from another server (a stand-in).
  v_caller_remote boolean := private.club_user_is_remote(v_caller);
BEGIN
  PERFORM private.challenge_check_window(p_period_start, p_day_starts);
  SELECT c.moderation_hidden, c.count_remote INTO v_hidden, v_count_remote FROM public.clubs AS c WHERE c.id = p_club_id;
  v_role := private.club_role(p_club_id, v_caller);
  IF v_hidden IS NULL OR (v_role IS NULL AND NOT private.club_can_view(p_club_id, v_caller)) THEN
    RAISE EXCEPTION 'Club not found.' USING ERRCODE = 'P0002', HINT = 'club_not_found';
  END IF;
  v_club := private.club_summary(p_club_id, v_caller);
  IF v_hidden THEN
    -- Removed by Saker moderators: members see only that, so they can leave.
    RETURN jsonb_build_object('schema_version', 1, 'club',
      jsonb_build_object('id', p_club_id, 'status', 'removed', 'my_role', v_role,
                         'name', v_club->'name', 'description', '', 'visibility', v_club->'visibility',
                         'member_count', v_club->'member_count'),
      'membership', NULL, 'challenges', '[]'::jsonb, 'period_start', p_period_start);
  END IF;

  IF v_role IS NOT NULL THEN
    SELECT jsonb_build_object(
             'role', m.role,
             'share_activity', m.share_activity,
             'hide_from_leaderboard', m.hide_from_leaderboard,
             'muted_until', CASE WHEN m.muted_until > pg_catalog.now() THEN m.muted_until END,
             'joined_at', m.joined_at)
      INTO v_membership
      FROM public.club_members AS m WHERE m.club_id = p_club_id AND m.user_id = v_caller;
    IF v_role IN ('owner', 'moderator') THEN
      v_club := v_club || jsonb_build_object(
        'invite_code', (SELECT c.invite_code FROM public.clubs AS c WHERE c.id = p_club_id),
        'open_requests', (SELECT count(*) FROM public.club_join_requests AS r
                           WHERE r.club_id = p_club_id AND r.kind = 'request'
                             AND private.club_subject_visible(v_caller, r.user_id)),
        -- CHANGED: how many members are on other servers, and how many of them on Saker Cloud,
        -- so the owner sees who a narrower reach would remove.
        'remote_members', (SELECT count(*) FROM public.club_members AS m
                             JOIN saker_fed.remote_people AS rp ON rp.shadow_user_id = m.user_id
                            WHERE m.club_id = p_club_id),
        'cloud_members', (SELECT count(*) FROM public.club_members AS m
                            JOIN saker_fed.remote_people AS rp ON rp.shadow_user_id = m.user_id
                           WHERE m.club_id = p_club_id AND rp.origin = saker_fed.cloud_origin()));
    END IF;

    WITH defs AS (
      SELECT cc.* FROM public.club_challenges AS cc
       WHERE cc.club_id = p_club_id AND cc.period_start = p_period_start
    ),
    sharers AS (
      -- CHANGED: totals from other servers count only when the club allows it. A member from
      -- another server always sees their own progress (my_progress), but when the club leaves
      -- such totals out, theirs is not ranked or added to the goal for them either.
      SELECT m.user_id, m.joined_at, m.hide_from_leaderboard,
             (v_count_remote OR NOT private.club_user_is_remote(m.user_id)) AS counts,
             CASE WHEN m.user_id = v_caller THEN p_day_starts
                  ELSE private.challenge_member_day_starts(m.user_id, p_period_start) END AS day_starts
        FROM public.club_members AS m
       WHERE m.club_id = p_club_id
         AND m.share_activity
         AND (m.user_id = v_caller OR NOT private.saker_account_hidden_from_others(m.user_id))
         AND (m.user_id = v_caller OR v_count_remote OR NOT private.club_user_is_remote(m.user_id))
    ),
    scores AS MATERIALIZED (
      SELECT s.user_id, k.metric, k.sport,
             -- CHANGED: what goes to another server leaves Garmin out (Garmin developer agreement
             -- 4.1). Members here still see totals with Garmin activities counted.
             CASE WHEN v_caller_remote AND NOT private.club_user_is_remote(s.user_id)
                  THEN private.challenge_progress_without_garmin(s.user_id, k.metric, k.sport, s.day_starts)
                  ELSE private.club_member_progress(s.user_id, k.metric, k.sport, s.day_starts, s.user_id = v_caller)
             END AS progress
        FROM sharers AS s
       CROSS JOIN (SELECT DISTINCT d.metric, d.sport FROM defs AS d) AS k
    ),
    rows_ AS (
      SELECT d.id AS challenge_id, s.user_id, s.joined_at, sc.progress, s.counts,
             (s.counts
              AND (s.user_id = v_caller
                   OR (NOT s.hide_from_leaderboard AND private.club_subject_visible(v_caller, s.user_id)))) AS shown
        FROM defs AS d
        JOIN scores AS sc ON sc.metric = d.metric AND sc.sport IS NOT DISTINCT FROM d.sport
        JOIN sharers AS s ON s.user_id = sc.user_id
    ),
    ranked AS (
      SELECT r.*, row_number() OVER (PARTITION BY r.challenge_id
                                     ORDER BY r.progress DESC, r.joined_at, r.user_id) AS rank
        FROM rows_ AS r
       WHERE r.shown
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', d.id,
             'kind', d.kind,
             'metric', d.metric,
             'sport', d.sport,
             'target', d.target,
             'created_at', d.created_at,
             'my_progress', (SELECT r.progress FROM rows_ AS r WHERE r.challenge_id = d.id AND r.user_id = v_caller),
             'total', CASE WHEN d.kind = 'goal'
                           THEN (SELECT coalesce(sum(r.progress), 0) FROM rows_ AS r WHERE r.challenge_id = d.id AND r.counts) END,
             'participants', (SELECT count(*) FROM rows_ AS r WHERE r.challenge_id = d.id AND r.counts),
             'completed', CASE WHEN d.kind = 'goal'
                               THEN (SELECT coalesce(sum(r.progress), 0) FROM rows_ AS r WHERE r.challenge_id = d.id AND r.counts) >= d.target
                               ELSE coalesce((SELECT r.progress FROM rows_ AS r WHERE r.challenge_id = d.id AND r.user_id = v_caller) >= d.target, false) END,
             'leaderboard', (
               SELECT coalesce(jsonb_agg(private.club_person(k.user_id) || jsonb_build_object(
                        'rank', k.rank, 'progress', k.progress, 'is_self', k.user_id = v_caller)
                        ORDER BY k.rank), '[]'::jsonb)
                 FROM ranked AS k
                WHERE k.challenge_id = d.id AND (k.rank <= 100 OR k.user_id = v_caller))
           ) ORDER BY (d.kind = 'goal') DESC, d.created_at, d.id), '[]'::jsonb)
      INTO v_challenges
      FROM defs AS d;
  END IF;

  RETURN jsonb_build_object(
    'schema_version', 1,
    'period_start', p_period_start,
    'club', v_club,
    'membership', v_membership,
    'challenges', coalesce(v_challenges, '[]'::jsonb));
END;
$function$;

-- 10. Blocked people -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.list_blocked_users(lim integer DEFAULT 20, cursor_ts timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(user_id uuid, username text, display_name text, avatar_url text, is_public boolean, blocked_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_lim integer := least(greatest(coalesce(lim, 20), 1), 50);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    select
      blocks.blocked_id as user_id,
      case when identity.visible then profile.username end,
      case when identity.visible
           then coalesce(nullif(profile.display_name, ''), profile.username, 'Saker athlete')
           else 'Saker athlete' end as display_name,
      case when identity.visible then profile.avatar_url end,
      identity.visible and profile.is_public,
      blocks.created_at as blocked_at
    from public.user_blocks blocks
    join public.user_profiles profile
      on profile.id = blocks.blocked_id
    -- The same rule as get_blocked_users_with_identity.
    cross join lateral (
      select not exists (
               select 1 from public.user_blocks back
                where back.blocker_id = blocks.blocked_id and back.blocked_id = current_user_id)
             and not public._is_user_socially_suspended(blocks.blocked_id) as visible
    ) identity
    where blocks.blocker_id = current_user_id
      and (cursor_ts is null or blocks.created_at < cursor_ts)
    order by blocks.created_at desc
    limit safe_lim;
end;
$function$;

-- 11. Programs with nutrition targets ------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.saker_ai_changeset_scopes(p_body jsonb)
 RETURNS text[]
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
DECLARE change jsonb; scopes text[]:='{}'; domain_scopes text[];
BEGIN
  IF jsonb_typeof(p_body->'changes')<>'array' OR jsonb_array_length(p_body->'changes') NOT BETWEEN 1 AND 8 THEN RETURN NULL; END IF;
  FOR change IN SELECT value FROM jsonb_array_elements(p_body->'changes') LOOP
    domain_scopes:=private.saker_ai_change_scopes(change->>'domain');
    IF domain_scopes IS NULL THEN RETURN NULL; END IF;
    scopes:=scopes||domain_scopes;
    -- A program can also replace the daily calorie and macro targets.
    IF jsonb_typeof(change#>'{payload,nutrition_targets}')='array' THEN
      scopes:=scopes||private.saker_ai_change_scopes('nutrition'); END IF;
  END LOOP;
  RETURN ARRAY(SELECT DISTINCT unnest(scopes) ORDER BY 1);
END; $function$;

COMMIT;
