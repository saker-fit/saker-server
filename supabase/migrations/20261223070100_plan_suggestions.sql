-- Forward only: plan suggestions. Someone you invite (a friend or a coach) sees your planned
-- sessions and can suggest changes; nothing changes until you approve the before and after.
--
-- Who
--   * One plan helper at a time (public.plan_helpers, keyed by the owner). The owner invites, the
--     helper accepts, and either can stop whenever they want. Stopping deletes the suggestions
--     between them. A block in either direction stops it too.
--   * The helper must be on this server (never a stand-in for another server) and one of the two
--     must follow the other. A helper can help up to 50 people.
--
-- What the helper sees: planned sessions from today for four weeks that are not done or skipped
-- (name, day, notes, targets, exercises and sets, cardio steps). Never what was done, weight,
-- food, health or anything else.
--
-- A suggestion (public.plan_suggestions) is a list of plan actions, the edit_plan command the AI
-- plan changes already use (20261107120050), with the versions the helper saw. It is tried as the
-- owner and rolled back when it is sent, so one that cannot work is refused right away. When the
-- owner opens it, the server makes a normal change preview for the owner, and approving applies
-- exactly that preview (private.saker_change_plan). If the plan moved on since, nothing is
-- changed and the owner is told.
--
-- Limits: 5 open suggestions per pair, 20 a day per helper, 20 actions each, open ones expire
-- after 14 days, decided ones are deleted after 30. Notes and names go through the word filter.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.plan_helpers (
  owner_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  helper_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  invited_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  CONSTRAINT plan_helpers_not_self_check CHECK (owner_id <> helper_id)
);
CREATE INDEX plan_helpers_helper ON public.plan_helpers (helper_id);
COMMENT ON TABLE public.plan_helpers IS
  'The one person who may see an account''s planned sessions and suggest changes. accepted_at null: '
  'invited. No client access; read and changed through the plan helper functions.';

CREATE TABLE public.plan_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  helper_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  note text NOT NULL DEFAULT ''
    CONSTRAINT plan_suggestions_note_check CHECK (char_length(note) <= 500),
  actions jsonb NOT NULL CONSTRAINT plan_suggestions_actions_check CHECK (jsonb_typeof(actions) = 'array'),
  before_sessions jsonb NOT NULL,
  after_sessions jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CONSTRAINT plan_suggestions_status_check CHECK (status IN ('pending', 'approved', 'declined')),
  preview_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CONSTRAINT plan_suggestions_decided_check CHECK ((status = 'pending') = (decided_at IS NULL))
);
CREATE INDEX plan_suggestions_owner ON public.plan_suggestions (owner_id, created_at DESC);
CREATE INDEX plan_suggestions_helper ON public.plan_suggestions (helper_id, created_at DESC);
COMMENT ON TABLE public.plan_suggestions IS
  'Plan changes a plan helper suggested. actions: the edit_plan actions; before_sessions and '
  'after_sessions: the sessions as they were and would be when it was sent. preview_id: the '
  'owner''s last change preview of it.';

DO $tables$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['plan_helpers', 'plan_suggestions'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
    EXECUTE format('CREATE POLICY saker_live_account ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
                   'USING ((SELECT public.saker_account_access_allowed())) '
                   'WITH CHECK ((SELECT public.saker_account_access_allowed()))', t);
    EXECUTE format('CREATE TRIGGER a_saker_account_write_barrier BEFORE INSERT OR UPDATE OR DELETE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION private.saker_authenticated_write_barrier()', t);
  END LOOP;
END $tables$;

-- Notification types. The list is extended rather than replaced, so another migration's types stay.
DO $types$
DECLARE v_types text[];
BEGIN
  SELECT array_agg(DISTINCT m[1]) INTO v_types
    FROM pg_constraint AS c,
         regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') AS m
   WHERE c.conrelid = 'public.notifications'::regclass AND c.conname = 'notifications_type_check';
  IF NOT coalesce(v_types @> ARRAY['follow_request', 'comment', 'like'], false) THEN
    RAISE EXCEPTION 'notifications_type_check is not what this migration expects.';
  END IF;
  v_types := v_types || ARRAY['plan_invite', 'plan_suggestion', 'plan_suggestion_approved'];
  ALTER TABLE public.notifications DROP CONSTRAINT notifications_type_check;
  EXECUTE format('ALTER TABLE public.notifications ADD CONSTRAINT notifications_type_check CHECK (type = ANY (%L::text[]))', v_types);
END $types$;

-- ===========================================================================
-- Helpers (no client can run them)
-- ===========================================================================
CREATE FUNCTION private.plan_help_caller()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL OR NOT public.saker_account_access_allowed()
     OR auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501', HINT = 'plan_help_not_signed_in';
  END IF;
  RETURN v_caller;
END;
$function$;

-- Whether p_helper may see and suggest on p_owner's plan right now.
CREATE FUNCTION private.plan_help_active(p_owner uuid, p_helper uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.plan_helpers AS h
                  WHERE h.owner_id = p_owner AND h.helper_id = p_helper AND h.accepted_at IS NOT NULL)
     AND NOT private.club_blocked(p_owner, p_helper)
     AND NOT private.saker_account_hidden_from_others(p_owner)
     AND NOT private.saker_account_hidden_from_others(p_helper);
$function$;

CREATE FUNCTION private.plan_help_notify(p_user uuid, p_type text, p_actor uuid, p_reference text, p_text text)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
  INSERT INTO public.notifications (user_id, type, actor_id, reference_id, message)
  SELECT p_user, p_type, p_actor, p_reference,
         coalesce((SELECT coalesce(nullif(pg_catalog.btrim(u.display_name), ''), u.username)
                     FROM public.user_profiles AS u WHERE u.id = p_actor), 'Someone') || p_text;
$function$;

CREATE FUNCTION private.plan_help_end(p_owner uuid, p_helper uuid)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
  DELETE FROM public.plan_suggestions AS s WHERE s.owner_id = p_owner AND s.helper_id = p_helper;
  DELETE FROM public.notifications AS n
   WHERE n.type IN ('plan_invite', 'plan_suggestion')
     AND ((n.user_id = p_owner AND n.actor_id = p_helper) OR (n.user_id = p_helper AND n.actor_id = p_owner))
     AND NOT (n.type = 'plan_invite' AND n.created_at > pg_catalog.now() - interval '1 day');
  DELETE FROM public.plan_helpers AS h WHERE h.owner_id = p_owner AND h.helper_id = p_helper;
$function$;

CREATE FUNCTION private.plan_help_after_block()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM private.plan_help_end(NEW.blocker_id, NEW.blocked_id);
  PERFORM private.plan_help_end(NEW.blocked_id, NEW.blocker_id);
  RETURN NULL;
END;
$function$;
CREATE TRIGGER plan_help_after_block AFTER INSERT ON public.user_blocks
  FOR EACH ROW EXECUTE FUNCTION private.plan_help_after_block();

-- Checks a helper's actions against what they may touch. The change framework checks the rest.
CREATE FUNCTION private.plan_suggestion_check(p_owner uuid, p_actions jsonb)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  a jsonb;
  v_text text;
  v_plan public.planned_workouts%ROWTYPE;
  v_day date;
  v_today date := (pg_catalog.now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF jsonb_typeof(p_actions) IS DISTINCT FROM 'array' OR jsonb_array_length(p_actions) NOT BETWEEN 1 AND 20
     OR octet_length(p_actions::text) > 65536 THEN
    RAISE EXCEPTION 'Check the suggestion.' USING ERRCODE = '22023', HINT = 'plan_suggestion_invalid';
  END IF;
  FOR a IN SELECT value FROM jsonb_array_elements(p_actions) LOOP
    IF jsonb_typeof(a) <> 'object' OR coalesce(a ->> 'action', '') NOT IN ('add', 'update', 'remove')
       OR coalesce(a ->> 'id', '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
       OR coalesce(jsonb_typeof(a -> 'workout'), 'object') <> 'object'
       OR a #> '{workout,program_id}' IS NOT NULL
       OR (a ->> 'action' = 'remove' AND (a ? 'workout' OR a ? 'exercises')) THEN
      RAISE EXCEPTION 'Check the suggestion.' USING ERRCODE = '22023', HINT = 'plan_suggestion_invalid';
    END IF;
    IF a #> '{workout,scheduled_date}' IS NOT NULL THEN
      v_day := saker_fed.safe_date(a #>> '{workout,scheduled_date}');
      IF v_day IS NULL OR v_day < v_today - 1 OR v_day > v_today + 60 THEN
        RAISE EXCEPTION 'Check the day.' USING ERRCODE = '22023', HINT = 'plan_suggestion_day';
      END IF;
    END IF;
    IF a ->> 'action' <> 'add' THEN
      SELECT * INTO v_plan FROM public.planned_workouts AS w
       WHERE w.user_id = p_owner AND w.sync_id = (a ->> 'id')::uuid
         AND w.is_current AND NOT w.is_completed AND NOT w.is_skipped
         AND w.scheduled_date BETWEEN v_today - 1 AND v_today + 29;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'The plan changed.' USING ERRCODE = 'P0002', HINT = 'plan_suggestion_changed';
      END IF;
      -- Cardio steps cannot be edited here, so targets that would no longer match them stay.
      IF a ->> 'action' = 'update'
         AND EXISTS (SELECT 1 FROM public.planned_workout_steps AS t WHERE t.planned_workout_id = v_plan.id)
         AND (a ? 'exercises'
              OR ((a -> 'workout') - ARRAY['name', 'notes', 'scheduled_date']) <> '{}'::jsonb) THEN
        RAISE EXCEPTION 'Check the suggestion.' USING ERRCODE = '22023', HINT = 'plan_suggestion_steps';
      END IF;
    END IF;
  END LOOP;
  SELECT string_agg(coalesce(x.value #>> '{workout,name}', '') || ' ' || coalesce(x.value #>> '{workout,notes}', '')
                    || ' ' || coalesce((SELECT string_agg(coalesce(e.value ->> 'notes', ''), ' ')
                         FROM jsonb_array_elements(CASE WHEN jsonb_typeof(x.value -> 'exercises') = 'array'
                                                        THEN x.value -> 'exercises' ELSE '[]'::jsonb END) AS e), ''), ' ')
    INTO v_text
    FROM jsonb_array_elements(p_actions) AS x;
  IF public._has_banned_word(v_text) THEN
    RAISE EXCEPTION 'Check the words.' USING ERRCODE = '22023', HINT = 'plan_suggestion_words';
  END IF;
END;
$function$;

-- The change framework's body for a suggestion.
CREATE FUNCTION private.plan_suggestion_change(p_actions jsonb)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
    'request_id', private.saker_uuid_v7(),
    'summary', 'Suggested plan change',
    'changes', jsonb_build_array(jsonb_build_object(
      'domain', 'planner', 'command', 'edit_plan',
      'entity_id', p_actions #> '{0,id}', 'expected_version', p_actions #> '{0,expected_version}',
      'payload', jsonb_build_object('actions', p_actions))));
$function$;

-- Tries a suggestion as the owner. The framework rolls every effect back; the preview row it
-- leaves is removed here. Raises when the plan would refuse the change.
CREATE FUNCTION private.plan_suggestion_try(p_owner uuid, p_actions jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_result jsonb;
BEGIN
  -- As trg_comment_notify asks for someone else (private.can_view_post_as): an error undoes the
  -- change of caller together with everything else in the block.
  BEGIN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', p_owner)::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_owner::text, true);
    v_result := private.saker_change_plan(p_owner, NULL, 'change_preview', private.plan_suggestion_change(p_actions));
    DELETE FROM private.ai_plan_previews AS p WHERE p.id = (v_result ->> 'preview_id')::uuid AND p.user_id = p_owner;
    PERFORM set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    PERFORM set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  EXCEPTION
    WHEN SQLSTATE 'PA429' THEN
      RAISE EXCEPTION 'Try again later.' USING ERRCODE = '54000', HINT = 'plan_suggestion_busy';
    WHEN SQLSTATE '22023' OR SQLSTATE '22P02' OR SQLSTATE '42501' OR SQLSTATE 'P9B01' OR SQLSTATE '22003' THEN
      RAISE EXCEPTION 'Check the suggestion.' USING ERRCODE = '22023', HINT = 'plan_suggestion_invalid';
  END;
  IF v_result ->> 'status' = 'conflict' THEN
    RAISE EXCEPTION 'The plan changed.' USING ERRCODE = 'P0002', HINT = 'plan_suggestion_changed';
  ELSIF v_result ->> 'status' IS DISTINCT FROM 'preview' THEN
    RAISE EXCEPTION 'Check the suggestion.' USING ERRCODE = '22023', HINT = 'plan_suggestion_invalid';
  END IF;
  RETURN v_result;
END;
$function$;

CREATE FUNCTION private.plan_suggestion_card(p_suggestion public.plan_suggestions, p_person uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
    'id', p_suggestion.id,
    'person', private.club_person(p_person),
    'note', p_suggestion.note,
    'status', CASE WHEN p_suggestion.status = 'pending'
                    AND p_suggestion.created_at <= pg_catalog.now() - interval '14 days'
                   THEN 'expired' ELSE p_suggestion.status END,
    'created_at', p_suggestion.created_at,
    'decided_at', p_suggestion.decided_at,
    'before', p_suggestion.before_sessions,
    'after', p_suggestion.after_sessions);
$function$;

-- ===========================================================================
-- What the app calls
-- ===========================================================================
CREATE FUNCTION public.get_plan_help()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.plan_help_caller();
BEGIN
  DELETE FROM public.plan_suggestions AS s
   WHERE (s.owner_id = v_caller OR s.helper_id = v_caller)
     AND (s.decided_at < pg_catalog.now() - interval '30 days' OR s.created_at < pg_catalog.now() - interval '60 days');
  RETURN jsonb_build_object(
    'schema_version', 1,
    'helper', (SELECT private.club_person(h.helper_id) || jsonb_build_object('accepted', h.accepted_at IS NOT NULL)
                 FROM public.plan_helpers AS h
                WHERE h.owner_id = v_caller AND private.club_subject_visible(v_caller, h.helper_id)),
    'helping', (SELECT coalesce(jsonb_agg(private.club_person(h.owner_id) || jsonb_build_object('accepted', h.accepted_at IS NOT NULL)
                                          ORDER BY h.accepted_at IS NOT NULL, h.invited_at DESC), '[]'::jsonb)
                  FROM public.plan_helpers AS h
                 WHERE h.helper_id = v_caller AND private.club_subject_visible(v_caller, h.owner_id)),
    'received', (SELECT coalesce(jsonb_agg(private.plan_suggestion_card(s, s.helper_id) ORDER BY s.created_at DESC, s.id), '[]'::jsonb)
                   FROM public.plan_suggestions AS s
                  WHERE s.owner_id = v_caller AND private.club_subject_visible(v_caller, s.helper_id)),
    'sent', (SELECT coalesce(jsonb_agg(private.plan_suggestion_card(s, s.owner_id) ORDER BY s.created_at DESC, s.id), '[]'::jsonb)
               FROM (SELECT * FROM public.plan_suggestions AS x
                      WHERE x.helper_id = v_caller ORDER BY x.created_at DESC, x.id LIMIT 50) AS s
              WHERE private.club_subject_visible(v_caller, s.owner_id)));
END;
$function$;

CREATE FUNCTION public.invite_plan_helper(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.plan_help_caller();
BEGIN
  IF private.saker_account_hidden_from_others(v_caller) THEN
    RAISE EXCEPTION 'Not allowed.' USING ERRCODE = '42501', HINT = 'plan_help_not_allowed';
  END IF;
  -- The same answer for someone missing, blocked, suspended or on another server.
  IF p_user_id IS NULL OR p_user_id = v_caller
     OR NOT EXISTS (SELECT 1 FROM public.user_profiles AS u WHERE u.id = p_user_id)
     OR NOT private.club_subject_visible(v_caller, p_user_id)
     OR private.club_user_is_remote(p_user_id)
     OR NOT EXISTS (SELECT 1 FROM public.user_follows AS f
                     WHERE f.status = 'accepted'
                       AND ((f.follower_id = v_caller AND f.following_id = p_user_id)
                         OR (f.follower_id = p_user_id AND f.following_id = v_caller))) THEN
    RAISE EXCEPTION 'Pick someone you follow or who follows you.' USING ERRCODE = 'P0002', HINT = 'plan_help_person';
  END IF;
  IF (SELECT count(*) FROM public.notifications AS n
       WHERE n.actor_id = v_caller AND n.type = 'plan_invite'
         AND n.created_at > pg_catalog.now() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION 'Try again tomorrow.' USING ERRCODE = '54000', HINT = 'plan_help_invite_limit';
  END IF;
  IF (SELECT count(*) FROM public.plan_helpers AS h WHERE h.helper_id = p_user_id) >= 50 THEN
    RAISE EXCEPTION 'They help too many people.' USING ERRCODE = '54000', HINT = 'plan_help_full';
  END IF;
  INSERT INTO public.plan_helpers (owner_id, helper_id) VALUES (v_caller, p_user_id)
  ON CONFLICT (owner_id) DO NOTHING;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You already have a plan helper.' USING ERRCODE = '54000', HINT = 'plan_help_exists';
  END IF;
  -- Inviting the same person again within a day does not notify them again.
  IF NOT EXISTS (SELECT 1 FROM public.notifications AS n
                  WHERE n.user_id = p_user_id AND n.actor_id = v_caller AND n.type = 'plan_invite'
                    AND n.created_at > pg_catalog.now() - interval '1 day') THEN
    PERFORM private.plan_help_notify(p_user_id, 'plan_invite', v_caller, v_caller::text, ' asked you to help with their training plan');
  END IF;
  RETURN public.get_plan_help();
END;
$function$;

CREATE FUNCTION public.answer_plan_invite(p_owner_id uuid, p_accept boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.plan_help_caller();
BEGIN
  IF p_accept IS NOT TRUE THEN
    DELETE FROM public.plan_helpers AS h
     WHERE h.owner_id = p_owner_id AND h.helper_id = v_caller AND h.accepted_at IS NULL;
  ELSE
    UPDATE public.plan_helpers AS h SET accepted_at = pg_catalog.now()
     WHERE h.owner_id = p_owner_id AND h.helper_id = v_caller AND h.accepted_at IS NULL
       AND private.club_subject_visible(v_caller, p_owner_id);
    IF NOT FOUND AND NOT private.plan_help_active(p_owner_id, v_caller) THEN
      RAISE EXCEPTION 'The invite is gone.' USING ERRCODE = 'P0002', HINT = 'plan_help_ended';
    END IF;
  END IF;
  RETURN public.get_plan_help();
END;
$function$;

-- p_owner_id null: the caller stops sharing their own plan. Otherwise the caller stops helping
-- that person.
CREATE FUNCTION public.stop_plan_help(p_owner_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.plan_help_caller();
BEGIN
  IF p_owner_id IS NULL THEN
    PERFORM private.plan_help_end(h.owner_id, h.helper_id) FROM public.plan_helpers AS h WHERE h.owner_id = v_caller;
  ELSE
    PERFORM private.plan_help_end(p_owner_id, v_caller);
  END IF;
  RETURN public.get_plan_help();
END;
$function$;

CREATE FUNCTION public.get_helped_plan(p_owner_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.plan_help_caller();
  -- A day early, so today is there in every time zone. The app shows from its own today on.
  v_from date := (pg_catalog.now() AT TIME ZONE 'UTC')::date - 1;
BEGIN
  IF NOT private.plan_help_active(p_owner_id, v_caller) THEN
    RAISE EXCEPTION 'No longer shared.' USING ERRCODE = 'P0002', HINT = 'plan_help_ended';
  END IF;
  RETURN jsonb_build_object(
    'schema_version', 1,
    'person', private.club_person(p_owner_id),
    'sessions', (
      SELECT coalesce(jsonb_agg(
               (private.saker_builder_detail(p_owner_id, w.sync_id)
                  - ARRAY['program_id', 'day_of_week', 'completed', 'current'])
               || jsonb_build_object('steps', (
                    SELECT coalesce(jsonb_agg(jsonb_build_object(
                             'type', t.step_type, 'duration_type', t.duration_type, 'duration_value', t.duration_value,
                             'distance_unit', t.distance_unit, 'target_type', t.target_type,
                             'target_value', t.target_value, 'description', t.description)
                             ORDER BY t.step_order, t.id), '[]'::jsonb)
                      FROM public.planned_workout_steps AS t WHERE t.planned_workout_id = w.id))
               ORDER BY w.scheduled_date, w.sort_order, w.id), '[]'::jsonb)
        FROM public.planned_workouts AS w
        JOIN private.sync_entities AS e
          ON e.user_id = p_owner_id AND e.domain = 'planner' AND e.entity_type = 'planned_workout'
         AND e.entity_id = w.sync_id AND e.change_type = 'upsert'
        LEFT JOIN public.training_programs AS g ON g.id = w.program_id
       WHERE w.user_id = p_owner_id
         AND w.is_current AND NOT w.is_completed AND NOT w.is_skipped
         AND (w.program_id IS NULL OR g.is_active)
         AND w.scheduled_date BETWEEN v_from AND v_from + 29),
    'sent', (SELECT coalesce(jsonb_agg(private.plan_suggestion_card(s, p_owner_id) ORDER BY s.created_at DESC, s.id), '[]'::jsonb)
               FROM public.plan_suggestions AS s WHERE s.owner_id = p_owner_id AND s.helper_id = v_caller));
END;
$function$;

CREATE FUNCTION public.send_plan_suggestion(p_owner_id uuid, p_note text, p_actions jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.plan_help_caller();
  v_note text := private.club_clean_body(coalesce(p_note, ''));
  v_result jsonb;
  v_id uuid;
BEGIN
  IF NOT private.plan_help_active(p_owner_id, v_caller) THEN
    RAISE EXCEPTION 'No longer shared.' USING ERRCODE = 'P0002', HINT = 'plan_help_ended';
  END IF;
  PERFORM 1 FROM public.plan_helpers AS h WHERE h.owner_id = p_owner_id FOR UPDATE;
  IF char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'Shorten the note.' USING ERRCODE = '22023', HINT = 'plan_suggestion_note';
  END IF;
  IF public._has_banned_word(v_note) THEN
    RAISE EXCEPTION 'Check the words.' USING ERRCODE = '22023', HINT = 'plan_suggestion_words';
  END IF;
  IF (SELECT count(*) FROM public.plan_suggestions AS s
       WHERE s.owner_id = p_owner_id AND s.status = 'pending'
         AND s.created_at > pg_catalog.now() - interval '14 days') >= 5 THEN
    RAISE EXCEPTION 'Wait for an answer first.' USING ERRCODE = '54000', HINT = 'plan_suggestion_waiting';
  END IF;
  IF (SELECT count(*) FROM public.plan_suggestions AS s
       WHERE s.helper_id = v_caller AND s.created_at > pg_catalog.now() - interval '1 day') >= 20 THEN
    RAISE EXCEPTION 'Try again tomorrow.' USING ERRCODE = '54000', HINT = 'plan_suggestion_limit';
  END IF;
  PERFORM private.saker_take_lock_rate_token('planner_write');
  PERFORM private.plan_suggestion_check(p_owner_id, p_actions);
  v_result := private.plan_suggestion_try(p_owner_id, p_actions);
  INSERT INTO public.plan_suggestions (owner_id, helper_id, note, actions, before_sessions, after_sessions)
  VALUES (p_owner_id, v_caller, v_note, p_actions,
          v_result #> '{changes,0,before,workouts}', v_result #> '{changes,0,after,workouts}')
  RETURNING id INTO v_id;
  PERFORM private.plan_help_notify(p_owner_id, 'plan_suggestion', v_caller, v_id::text, ' suggested a change to your plan');
  RETURN jsonb_build_object('schema_version', 1, 'suggestion_id', v_id);
END;
$function$;

CREATE FUNCTION public.withdraw_plan_suggestion(p_suggestion_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.plan_help_caller();
  v_owner uuid;
BEGIN
  DELETE FROM public.plan_suggestions AS s
   WHERE s.id = p_suggestion_id AND s.helper_id = v_caller AND s.status = 'pending'
  RETURNING s.owner_id INTO v_owner;
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Already answered.' USING ERRCODE = 'P0002', HINT = 'plan_suggestion_gone';
  END IF;
  DELETE FROM public.notifications AS n
   WHERE n.user_id = v_owner AND n.type = 'plan_suggestion' AND n.reference_id = p_suggestion_id::text;
  RETURN jsonb_build_object('schema_version', 1, 'suggestion_id', p_suggestion_id, 'withdrawn', true);
END;
$function$;

-- The owner opens a suggestion. state: ready (approve with preview_id), changed (the plan moved
-- on since it was sent; before and after are as they were then) or closed (already answered,
-- expired).
CREATE FUNCTION public.review_plan_suggestion(p_suggestion_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.plan_help_caller();
  v_row public.plan_suggestions;
  v_card jsonb;
  v_result jsonb;
BEGIN
  SELECT * INTO v_row FROM public.plan_suggestions AS s
   WHERE s.id = p_suggestion_id AND s.owner_id = v_caller
     AND private.club_subject_visible(v_caller, s.helper_id)
     FOR UPDATE;
  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'Suggestion not found.' USING ERRCODE = 'P0002', HINT = 'plan_suggestion_gone';
  END IF;
  v_card := private.plan_suggestion_card(v_row, v_row.helper_id);
  IF v_card ->> 'status' <> 'pending' THEN
    RETURN jsonb_build_object('schema_version', 1, 'state', 'closed', 'suggestion', v_card);
  END IF;
  PERFORM private.saker_take_lock_rate_token('planner_write');
  -- Opening it again replaces the last preview, so reviews never use up the account's quota.
  DELETE FROM private.ai_plan_previews AS p
   WHERE p.id = v_row.preview_id AND p.user_id = v_caller AND p.applied_result IS NULL;
  BEGIN
    v_result := private.saker_change_plan(v_caller, NULL, 'change_preview', private.plan_suggestion_change(v_row.actions));
  EXCEPTION WHEN SQLSTATE '22023' OR SQLSTATE '42501' OR SQLSTATE 'P9B01' THEN
    v_result := NULL;
  END;
  UPDATE public.plan_suggestions AS s SET preview_id = (v_result ->> 'preview_id')::uuid WHERE s.id = v_row.id;
  IF v_result ->> 'status' IS DISTINCT FROM 'preview' THEN
    RETURN jsonb_build_object('schema_version', 1, 'state', 'changed', 'suggestion', v_card);
  END IF;
  RETURN jsonb_build_object('schema_version', 1, 'state', 'ready', 'preview_id', v_result -> 'preview_id',
    'suggestion', v_card || jsonb_build_object(
      'before', v_result #> '{changes,0,before,workouts}', 'after', v_result #> '{changes,0,after,workouts}'));
END;
$function$;

-- The owner's answer. Approving needs the preview they looked at. state: approved, declined or
-- changed (nothing was changed; open it again).
CREATE FUNCTION public.answer_plan_suggestion(p_suggestion_id uuid, p_approve boolean, p_preview_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := private.plan_help_caller();
  v_row public.plan_suggestions;
  v_result jsonb;
BEGIN
  SELECT * INTO v_row FROM public.plan_suggestions AS s
   WHERE s.id = p_suggestion_id AND s.owner_id = v_caller FOR UPDATE;
  IF v_row.id IS NULL THEN
    RAISE EXCEPTION 'Suggestion not found.' USING ERRCODE = 'P0002', HINT = 'plan_suggestion_gone';
  END IF;
  IF v_row.status <> 'pending' THEN
    -- A repeated tap gets the first answer.
    RETURN jsonb_build_object('schema_version', 1, 'state', v_row.status);
  END IF;
  IF p_approve IS TRUE THEN
    IF NOT private.club_subject_visible(v_caller, v_row.helper_id)
       OR v_row.created_at <= pg_catalog.now() - interval '14 days' THEN
      RAISE EXCEPTION 'Suggestion not found.' USING ERRCODE = 'P0002', HINT = 'plan_suggestion_gone';
    END IF;
    IF p_preview_id IS NULL OR v_row.preview_id IS DISTINCT FROM p_preview_id THEN
      RETURN jsonb_build_object('schema_version', 1, 'state', 'changed');
    END IF;
    PERFORM private.saker_take_lock_rate_token('planner_write');
    BEGIN
      v_result := private.saker_change_plan(v_caller, NULL, 'change_apply', jsonb_build_object('preview_id', p_preview_id));
    EXCEPTION WHEN SQLSTATE 'PA404' OR SQLSTATE 'PA410' OR SQLSTATE 'P9B01' THEN
      v_result := NULL;
    END;
    IF v_result ->> 'status' IS DISTINCT FROM 'applied' THEN
      RETURN jsonb_build_object('schema_version', 1, 'state', 'changed');
    END IF;
  ELSE
    DELETE FROM private.ai_plan_previews AS p
     WHERE p.id = v_row.preview_id AND p.user_id = v_caller AND p.applied_result IS NULL;
  END IF;
  UPDATE public.plan_suggestions AS s
     SET status = CASE WHEN p_approve IS TRUE THEN 'approved' ELSE 'declined' END,
         decided_at = pg_catalog.now(), actions = '[]'::jsonb
   WHERE s.id = v_row.id;
  IF p_approve IS TRUE THEN
    PERFORM private.plan_help_notify(v_row.helper_id, 'plan_suggestion_approved', v_caller, v_caller::text, ' approved your plan suggestion');
  END IF;
  RETURN jsonb_build_object('schema_version', 1, 'state', CASE WHEN p_approve IS TRUE THEN 'approved' ELSE 'declined' END);
END;
$function$;

DO $acl$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc AS p
            WHERE (p.pronamespace = 'private'::regnamespace
                   AND (p.proname LIKE 'plan\_help\_%' OR p.proname LIKE 'plan\_suggestion\_%'))
               OR (p.pronamespace = 'public'::regnamespace
                   AND p.proname IN ('get_plan_help', 'invite_plan_helper', 'answer_plan_invite', 'stop_plan_help', 'get_helped_plan',
                                     'send_plan_suggestion', 'withdraw_plan_suggestion', 'review_plan_suggestion', 'answer_plan_suggestion')) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END $acl$;
GRANT EXECUTE ON FUNCTION
  public.get_plan_help(),
  public.invite_plan_helper(uuid),
  public.answer_plan_invite(uuid, boolean),
  public.stop_plan_help(uuid),
  public.get_helped_plan(uuid),
  public.send_plan_suggestion(uuid, text, jsonb),
  public.withdraw_plan_suggestion(uuid),
  public.review_plan_suggestion(uuid),
  public.answer_plan_suggestion(uuid, boolean, uuid)
TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
