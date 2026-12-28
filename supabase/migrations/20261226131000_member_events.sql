-- Events people add themselves: any race, plus HYROX races and powerlifting meets, which have no
-- distance. Each one is private (only its creator sees it) or public (everyone signed in finds it).
--
-- * create_member_event: a public event is published at once after the checks below; nobody at
--   Saker has to approve it. create_user_race stays as it is for older apps.
-- * list_member_events / get_member_event: public events in the catalog's race shape. They never
--   say who added one. The creator's id is not readable by others either: auto-published rows are
--   left out of the "approved user race" read policy.
-- * remove_member_event: the creator deletes a private event or takes a public one down.
-- * report_member_event (through submit_content_report, so the report e-mail and the /ops queue
--   work): three reports from three different people hide an event. An operator who approves it
--   again in /ops restores it, and earlier reports no longer count.
-- * Medals: an event with no distance has the medal key uei-<id>-0. At most 3 medals a day for
--   events people added.
--
-- Additive. Needs 20261226130000 (sport names and medal words).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. Columns and states ---------------------------------------------------------------------------

ALTER TABLE public.event_instances
  ADD COLUMN auto_published boolean NOT NULL DEFAULT false,
  ADD COLUMN official_url text,
  ADD COLUMN hidden_at timestamptz;
ALTER TABLE public.event_instances
  ADD CONSTRAINT event_instances_official_url_check
    CHECK (official_url IS NULL OR (char_length(official_url) <= 300 AND official_url ~ '^https://[^\s<>"]+$'));
ALTER TABLE public.event_instances DROP CONSTRAINT event_instances_approval_status_check;
ALTER TABLE public.event_instances ADD CONSTRAINT event_instances_approval_status_check
  CHECK (approval_status IN ('pending', 'approved', 'rejected', 'private'));
ALTER TABLE public.event_instances ADD CONSTRAINT event_instances_private_needs_place
  CHECK (approval_status <> 'private' OR place_id IS NOT NULL);

COMMENT ON COLUMN public.event_instances.auto_published IS
  'Published by create_member_event without a review. Read through list_member_events only, which leaves the creator out.';
COMMENT ON COLUMN public.event_instances.official_url IS 'Official event page the creator gave (https).';
COMMENT ON COLUMN public.event_instances.hidden_at IS
  'When a public member event was taken down by its creator or by three reports.';

CREATE INDEX event_instances_public_events_idx ON public.event_instances (date, id)
  WHERE place_id IS NOT NULL AND approval_status = 'approved' AND duplicate_of_event_instance_id IS NULL;

DROP POLICY event_instances_select_approved_user_race ON public.event_instances;
CREATE POLICY event_instances_select_approved_user_race ON public.event_instances
  FOR SELECT TO authenticated
  USING (place_id IS NOT NULL AND approval_status = 'approved' AND NOT auto_published
         AND duplicate_of_event_instance_id IS NULL);

-- 2. The guard: a client can never publish by writing the table -----------------------------------

CREATE OR REPLACE FUNCTION private.saker_event_instance_user_race_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $function$
BEGIN
  -- The owner (SQL editor), service role and jobs carry no authenticated JWT role. Account
  -- deletion (service_role only today) may reassign a shared race's creator; its flag is
  -- honoured too in case a future caller runs it with a user JWT. The member event functions set
  -- their own flag after their checks, for one statement; clients cannot set either one.
  IF COALESCE(auth.role(), '') <> 'authenticated'
     OR COALESCE(current_setting('app.account_deletion', true), '') = 'on'
     OR COALESCE(current_setting('app.member_event', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.approval_status := CASE WHEN NEW.place_id IS NULL THEN 'approved' ELSE 'pending' END;
    NEW.approved_at := NULL;
    NEW.auto_published := false;
    NEW.official_url := NULL;
    NEW.hidden_at := NULL;
    RETURN NEW;
  END IF;

  IF NEW.approval_status IS DISTINCT FROM OLD.approval_status
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.place_id IS DISTINCT FROM OLD.place_id
     OR NEW.auto_published IS DISTINCT FROM OLD.auto_published
     OR NEW.official_url IS DISTINCT FROM OLD.official_url
     OR NEW.hidden_at IS DISTINCT FROM OLD.hidden_at THEN
    RAISE EXCEPTION 'Race approval and place are set by Saker.' USING ERRCODE = '42501';
  END IF;

  -- Published now, or taken down: a hidden event must stay as people reported it.
  IF OLD.place_id IS NOT NULL AND (OLD.approval_status = 'approved' OR OLD.hidden_at IS NOT NULL)
     AND (NEW.name, NEW.date, NEW.sport_key, NEW.location_string, NEW.canonical_distance_meters,
          NEW.official_event_id, NEW.duplicate_of_event_instance_id, NEW.created_by_user_id,
          NEW.timezone_name, NEW.start_at_utc, NEW.latitude, NEW.longitude, NEW.visibility,
          NEW.status, NEW.is_unlisted)
         IS DISTINCT FROM
         (OLD.name, OLD.date, OLD.sport_key, OLD.location_string, OLD.canonical_distance_meters,
          OLD.official_event_id, OLD.duplicate_of_event_instance_id, OLD.created_by_user_id,
          OLD.timezone_name, OLD.start_at_utc, OLD.latitude, OLD.longitude, OLD.visibility,
          OLD.status, OLD.is_unlisted) THEN
    RAISE EXCEPTION 'An approved race can only be changed by Saker.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

-- 3. One event in the catalog's race shape ---------------------------------------------------------

-- HYROX races and powerlifting meets: no distance, and one event runs over several days.
CREATE FUNCTION private.saker_event_is_indoor(p_sport_key text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $function$
  SELECT COALESCE(p_sport_key LIKE 'hyrox%' OR p_sport_key = 'powerlifting_meet', false);
$function$;

-- A duathlon, aquabike or swim-run has no set length, so its distance may be left out too.
CREATE FUNCTION private.saker_event_distance_optional(p_sport_key text)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $function$
  SELECT COALESCE(p_sport_key LIKE 'tri%', false) OR private.saker_event_is_indoor(p_sport_key);
$function$;

CREATE FUNCTION private.saker_member_event_json(p_event_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $function$
  SELECT jsonb_build_object(
    'id', 'uei-' || ei.id::text,
    'source', 'user',
    'name', ei.name,
    'city', pl.city,
    'state', pl.state,
    'timezone', COALESCE(ei.timezone_name, pl.timezone),
    'date', to_char(ei.date, 'YYYY-MM-DD'),
    'url', ei.official_url,
    'approval_status', ei.approval_status,
    -- Only ever about the caller: who added an event is never said.
    'mine', COALESCE(ei.created_by_user_id = auth.uid(), false),
    'sport_key', ei.sport_key,
    'distance_m', round(ei.canonical_distance_meters)::integer,
    'medal_key', 'uei-' || ei.id::text || '-'
                 || COALESCE(round(ei.canonical_distance_meters)::integer, 0)::text)
    FROM public.event_instances ei
    JOIN public.race_places pl ON pl.id = ei.place_id
   WHERE ei.id = p_event_id;
$function$;

-- 4. Add ------------------------------------------------------------------------------------------

CREATE FUNCTION public.create_member_event(
  p_name text,
  p_date date,
  p_place_id text,
  p_sport_key text,
  p_distance_m numeric DEFAULT NULL,
  p_public boolean DEFAULT false,
  p_official_url text DEFAULT NULL,
  p_not_a_duplicate boolean DEFAULT false
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_norm text;
  v_url text := NULLIF(btrim(COALESCE(p_official_url, '')), '');
  v_place public.race_places%ROWTYPE;
  v_indoor boolean := private.saker_event_is_indoor(p_sport_key);
  v_distance integer;
  v_days integer;
  v_match uuid;
  v_race_id text;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to add an event.' USING ERRCODE = '42501';
  END IF;

  v_name := regexp_replace(btrim(COALESCE(p_name, '')), '\s+', ' ', 'g');
  IF char_length(v_name) NOT BETWEEN 3 AND 120 THEN
    RAISE EXCEPTION 'The name must be 3 to 120 characters.' USING ERRCODE = '22023';
  END IF;
  v_norm := private.saker_race_name_normalize(v_name);
  IF char_length(v_norm) < 3 THEN
    RAISE EXCEPTION 'The name must contain letters or numbers.' USING ERRCODE = '22023';
  END IF;
  IF p_date IS NULL OR p_date < DATE '2000-01-01' OR p_date > CURRENT_DATE + 730 THEN
    RAISE EXCEPTION 'The date must be between 2000 and two years from today.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_place FROM public.race_places pl WHERE pl.id = p_place_id AND pl.is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pick the town from the list.' USING ERRCODE = '22023';
  END IF;
  IF p_sport_key IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.sport_types st WHERE st.key = p_sport_key AND st.is_active) THEN
    RAISE EXCEPTION 'Unknown sport.' USING ERRCODE = '22023';
  END IF;
  IF NOT v_indoor AND NOT (p_distance_m IS NULL AND private.saker_event_distance_optional(p_sport_key)) THEN
    IF p_distance_m IS NULL OR p_distance_m < 100 OR p_distance_m > 999999 THEN
      RAISE EXCEPTION 'Distance must be 100 m to 999 km.' USING ERRCODE = '22023';
    END IF;
    v_distance := round(p_distance_m)::integer;
  END IF;
  IF v_url IS NOT NULL AND (char_length(v_url) > 300 OR v_url !~ '^https://[^\s<>"@]+\.[^\s<>"@]+$') THEN
    RAISE EXCEPTION 'The link must be a full address that starts with https://' USING ERRCODE = '22023';
  END IF;

  -- What everyone will read.
  IF COALESCE(p_public, false) THEN
    IF public._has_banned_word(v_name) OR public._has_banned_word(COALESCE(v_url, '')) THEN
      RAISE EXCEPTION 'Please choose a different name for a public event.' USING ERRCODE = '22023';
    END IF;
    IF v_name ~* '(https?:|www\.|\S@\S+\.|\.(com|net|org|fit|io|co)\M|(\d[\s().-]*){9,})' THEN
      RAISE EXCEPTION 'A public event''s name can''t hold a link, an e-mail address or a phone number.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- 10 per day, duplicate probes included (PT429, rolls back with the call).
  PERFORM private.saker_take_social_rate_token(v_uid, 'race_add');

  IF NOT COALESCE(p_not_a_duplicate, false) THEN
    -- These events run over several days, so people pick different ones.
    v_days := CASE WHEN v_indoor THEN 4 ELSE 1 END;
    -- A public event, or one of the caller's own, in this town around this date.
    SELECT ei.id INTO v_match
      FROM public.event_instances ei
     WHERE ei.place_id = v_place.id
       AND ei.date BETWEEN p_date - v_days AND p_date + v_days
       AND ei.duplicate_of_event_instance_id IS NULL
       AND (ei.approval_status = 'approved'
            OR (ei.approval_status IN ('pending', 'private') AND ei.created_by_user_id = v_uid))
       AND private.saker_event_is_indoor(ei.sport_key) = v_indoor
       AND public.similarity(private.saker_race_name_normalize(ei.name), v_norm) > 0.5
     ORDER BY public.similarity(private.saker_race_name_normalize(ei.name), v_norm) DESC,
              abs(ei.date - p_date), (ei.approval_status = 'approved') DESC, ei.created_at, ei.id
     LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('result', 'duplicate', 'match', 'member_event',
                                'race', private.saker_member_event_json(v_match));
    END IF;

    IF NOT v_indoor THEN
      SELECT r.id INTO v_race_id
        FROM public.race_catalog r
       WHERE r.is_published
         AND r.state = v_place.state
         AND lower(r.city) = lower(v_place.city)
         AND (r.date BETWEEN p_date - 1 AND p_date + 1 OR EXISTS (
               SELECT 1 FROM public.race_catalog_distances d
                WHERE d.race_id = r.id AND d.date BETWEEN p_date - 1 AND p_date + 1))
         AND public.similarity(r.name_search, v_norm) > 0.5
       ORDER BY public.similarity(r.name_search, v_norm) DESC, r.id
       LIMIT 1;
      IF FOUND THEN
        RETURN jsonb_build_object('result', 'duplicate', 'match', 'race_catalog',
                                  'race_id', v_race_id,
                                  'race', private.saker_race_catalog_json(v_race_id));
      END IF;
    END IF;
  END IF;

  -- Surface the existing 3-per-hour event_instances limit as PT429 instead of a plain error.
  IF (SELECT count(*) FROM public.event_instances ei
       WHERE ei.created_by_user_id = v_uid AND ei.created_at > now() - interval '1 hour') >= 3 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'PT429',
      MESSAGE = 'Too many requests. Try again shortly.',
      DETAIL = 'saker_social_rate_limit:race_add';
  END IF;

  PERFORM set_config('app.member_event', 'on', true);
  INSERT INTO public.event_instances (
    name, date, sport_key, location_string, canonical_distance_meters, place_id, timezone_name,
    approval_status, approved_at, auto_published, official_url)
  VALUES (
    v_name, p_date, p_sport_key, v_place.city || ', ' || v_place.state, v_distance, v_place.id,
    v_place.timezone,
    CASE WHEN COALESCE(p_public, false) THEN 'approved' ELSE 'private' END,
    CASE WHEN COALESCE(p_public, false) THEN now() END,
    COALESCE(p_public, false), v_url)
  RETURNING id INTO v_id;
  PERFORM set_config('app.member_event', 'off', true);

  RETURN jsonb_build_object('result', 'created', 'race', private.saker_member_event_json(v_id));
END;
$function$;

-- 5. Find -----------------------------------------------------------------------------------------

CREATE FUNCTION public.list_member_events(
  p_from date,
  p_to date DEFAULT NULL,
  p_state text DEFAULT NULL,
  p_q text DEFAULT NULL,
  p_limit integer DEFAULT 200
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_q text;
BEGIN
  IF v_uid IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to browse events.' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL THEN
    RAISE EXCEPTION 'A start date is required.' USING ERRCODE = '22023';
  END IF;
  IF p_state IS NOT NULL AND p_state !~ '^[A-Za-z]{2}$' THEN
    RAISE EXCEPTION 'State must be a two-letter code.' USING ERRCODE = '22023';
  END IF;
  IF char_length(COALESCE(p_q, '')) > 200 THEN
    RAISE EXCEPTION 'Search must be at most 200 characters.' USING ERRCODE = '22023';
  END IF;
  v_q := NULLIF(private.saker_race_name_normalize(COALESCE(p_q, '')), '');
  RETURN (
    SELECT COALESCE(jsonb_agg(private.saker_member_event_json(m.id) ORDER BY m.date, m.id), '[]'::jsonb)
      FROM (
        SELECT ei.id, ei.date
          FROM public.event_instances ei
          JOIN public.race_places pl ON pl.id = ei.place_id
         WHERE ei.approval_status = 'approved'
           AND ei.duplicate_of_event_instance_id IS NULL
           AND ei.date >= p_from
           AND (p_to IS NULL OR ei.date <= p_to)
           AND (p_state IS NULL OR pl.state = upper(p_state))
           AND (v_q IS NULL OR NOT EXISTS (
                 SELECT 1 FROM unnest(string_to_array(v_q, ' ')) AS word
                  WHERE position(word IN private.saker_race_name_normalize(ei.name || ' ' || pl.city)) = 0))
           -- Someone who blocked a person does not see what that person adds.
           AND NOT EXISTS (
                 SELECT 1 FROM public.user_blocks b
                  WHERE (b.blocker_id = v_uid AND b.blocked_id = ei.created_by_user_id)
                     OR (b.blocker_id = ei.created_by_user_id AND b.blocked_id = v_uid))
         ORDER BY ei.date, ei.id
         LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500)) m);
END;
$function$;

-- 6. Take down ------------------------------------------------------------------------------------

CREATE FUNCTION public.remove_member_event(p_event_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_event public.event_instances%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to change an event.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_event FROM public.event_instances ei
   WHERE ei.id = p_event_id AND ei.created_by_user_id = v_uid
     AND ei.place_id IS NOT NULL AND ei.official_event_id IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This event is not yours to change.' USING ERRCODE = '42501';
  END IF;
  -- An event with results on it stays, out of sight: deleting it would delete them.
  IF v_event.approval_status IN ('private', 'pending')
     AND NOT EXISTS (SELECT 1 FROM public.user_event_participations p WHERE p.event_instance_id = p_event_id) THEN
    DELETE FROM public.event_instances ei WHERE ei.id = p_event_id;
    RETURN 'deleted';
  END IF;
  IF v_event.hidden_at IS NULL THEN
    PERFORM set_config('app.member_event', 'on', true);
    UPDATE public.event_instances ei
       SET approval_status = 'rejected', hidden_at = now()
     WHERE ei.id = p_event_id;
    PERFORM set_config('app.member_event', 'off', true);
  END IF;
  RETURN 'hidden';
END;
$function$;

-- 7. Reports --------------------------------------------------------------------------------------

ALTER TABLE public.content_reports DROP CONSTRAINT content_reports_target_type_check;
ALTER TABLE public.content_reports ADD CONSTRAINT content_reports_target_type_check
  CHECK (target_type = ANY (ARRAY['post'::text, 'comment'::text, 'user_profile'::text,
                                  'club'::text, 'club_post'::text, 'member_event'::text]));
ALTER TABLE public.moderation_action_log DROP CONSTRAINT moderation_action_log_target_type_check;
ALTER TABLE public.moderation_action_log ADD CONSTRAINT moderation_action_log_target_type_check
  CHECK (target_type = ANY (ARRAY['post'::text, 'comment'::text, 'user_profile'::text,
                                  'club'::text, 'club_post'::text, 'member_event'::text]));

DO $patch$
DECLARE
  v_def text;
  v_new text;
BEGIN
  v_def := replace(pg_get_functiondef('public._normalize_content_report_target_type(text)'::regprocedure), chr(13), '');
  v_new := replace(v_def, '''club'', ''club_post'')', '''club'', ''club_post'', ''member_event'')');
  IF v_new = v_def THEN
    RAISE EXCEPTION 'member events: _normalize_content_report_target_type is not the expected version';
  END IF;
  EXECUTE v_new;

  v_def := replace(pg_get_functiondef('public.submit_content_report(text,uuid,text,text)'::regprocedure), chr(13), '');
  v_new := replace(v_def,
    E'  -- Clubs v1: a club post, reported by a member who can see it.\n',
    E'  -- An event someone added and made public.\n'
    || E'  ELSIF _target_type = ''member_event'' THEN\n'
    || E'    SELECT\n'
    || E'      ei.created_by_user_id,\n'
    || E'      jsonb_build_object(\n'
    || E'        ''event_id'', ei.id,\n'
    || E'        ''name'', ei.name,\n'
    || E'        ''date'', ei.date,\n'
    || E'        ''location'', ei.location_string,\n'
    || E'        ''sport_key'', ei.sport_key,\n'
    || E'        ''official_url'', ei.official_url\n'
    || E'      )\n'
    || E'      INTO _target_owner_user_id, _target_preview_snapshot\n'
    || E'      FROM public.event_instances ei\n'
    || E'     WHERE ei.id = p_target_id\n'
    || E'       AND ei.place_id IS NOT NULL\n'
    || E'       AND ei.approval_status = ''approved''\n'
    || E'       AND ei.duplicate_of_event_instance_id IS NULL;\n\n'
    || E'    IF _target_owner_user_id IS NULL THEN\n'
    || E'      RAISE EXCEPTION ''Event not found or not visible'';\n'
    || E'    END IF;\n'
    || E'  -- Clubs v1: a club post, reported by a member who can see it.\n');
  IF v_new = v_def THEN
    RAISE EXCEPTION 'member events: submit_content_report is not the expected version';
  END IF;
  EXECUTE v_new;
END;
$patch$;

-- Three open reports by three people since the event was last approved hide it.
CREATE FUNCTION private.saker_member_event_reported()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  -- One report at a time per event, so two at once cannot both count two.
  PERFORM 1 FROM public.event_instances ei WHERE ei.id = NEW.target_id FOR UPDATE;
  PERFORM set_config('app.member_event', 'on', true);
  UPDATE public.event_instances ei
     SET approval_status = 'rejected', hidden_at = now()
   WHERE ei.id = NEW.target_id
     AND ei.approval_status = 'approved'
     AND ei.place_id IS NOT NULL
     AND (SELECT count(DISTINCT cr.reporter_user_id)
            FROM public.content_reports cr
           WHERE cr.target_type = 'member_event'
             AND cr.target_id = NEW.target_id
             AND cr.status IN ('open', 'under_review')
             AND cr.created_at >= COALESCE(ei.approved_at, ei.created_at)) >= 3;
  PERFORM set_config('app.member_event', 'off', true);
  RETURN NULL;
END;
$function$;

CREATE TRIGGER content_reports_member_event_hide
  AFTER INSERT ON public.content_reports
  FOR EACH ROW WHEN (NEW.target_type = 'member_event')
  EXECUTE FUNCTION private.saker_member_event_reported();

-- An operator who approves a hidden event again clears the mark and starts a new count.
CREATE FUNCTION private.saker_member_event_restored()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $function$
BEGIN
  NEW.hidden_at := NULL;
  NEW.approved_at := now();
  RETURN NEW;
END;
$function$;

CREATE TRIGGER event_instances_zz_member_event_restored
  BEFORE UPDATE OF approval_status ON public.event_instances
  FOR EACH ROW WHEN (OLD.hidden_at IS NOT NULL AND NEW.approval_status = 'approved')
  EXECUTE FUNCTION private.saker_member_event_restored();

-- 8. Medals ---------------------------------------------------------------------------------------

DO $patch$
DECLARE
  v_def text;
  v_new text;
BEGIN
  v_def := replace(pg_get_functiondef('private.saker_medal_source(text)'::regprocedure), chr(13), '');
  v_new := replace(v_def,
    E'       AND ei.canonical_distance_meters IS NOT NULL\n'
    || E'       AND round(ei.canonical_distance_meters)::text = v_match[2];',
    E'       AND (ei.canonical_distance_meters IS NOT NULL\n'
    || E'            OR private.saker_event_distance_optional(ei.sport_key))\n'
    || E'       AND COALESCE(round(ei.canonical_distance_meters), 0)::text = v_match[2];');
  IF v_new = v_def THEN
    RAISE EXCEPTION 'member events: saker_medal_source is not the expected version';
  END IF;
  EXECUTE v_new;

  v_def := replace(pg_get_functiondef('public.request_medal(text,text)'::regprocedure), chr(13), '');
  v_new := replace(v_def,
    E'    PERFORM private.saker_take_social_rate_token(v_uid, ''medal_request'');\n',
    E'    PERFORM private.saker_take_social_rate_token(v_uid, ''medal_request'');\n'
    || E'    -- 3 per day for events people added themselves.\n'
    || E'    IF p_medal_key LIKE ''uei-%'' THEN\n'
    || E'      PERFORM private.saker_take_social_rate_token(v_uid, ''medal_member_event'');\n'
    || E'    END IF;\n');
  IF v_new = v_def THEN
    RAISE EXCEPTION 'member events: request_medal is not the expected version';
  END IF;
  EXECUTE v_new;
END;
$patch$;

-- The two action lists keep whatever they hold and gain one entry.
DO $actions$
DECLARE
  v_table text;
  v_def text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['social_rate_limits', 'social_rate_events'] LOOP
    SELECT pg_get_constraintdef(c.oid) INTO STRICT v_def
      FROM pg_constraint c
     WHERE c.conrelid = ('private.' || v_table)::regclass AND c.conname = v_table || '_action_check';
    EXECUTE format('ALTER TABLE private.%I DROP CONSTRAINT %I', v_table, v_table || '_action_check');
    EXECUTE format('ALTER TABLE private.%I ADD CONSTRAINT %I %s', v_table, v_table || '_action_check',
      replace(v_def, 'ARRAY[', 'ARRAY[''medal_member_event''::text, '));
  END LOOP;
END;
$actions$;
INSERT INTO private.social_rate_limits (action, window_length, max_events)
VALUES ('medal_member_event', interval '1 day', 3)
ON CONFLICT (action, window_length) DO NOTHING;

-- 9. Grants ---------------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION private.saker_event_is_indoor(text), private.saker_event_distance_optional(text),
  private.saker_member_event_json(uuid), private.saker_member_event_reported(),
  private.saker_member_event_restored(), private.saker_event_instance_user_race_guard()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_member_event(text, date, text, text, numeric, boolean, text, boolean),
  public.list_member_events(date, date, text, text, integer), public.remove_member_event(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_member_event(text, date, text, text, numeric, boolean, text, boolean),
  public.list_member_events(date, date, text, text, integer), public.remove_member_event(uuid)
  TO authenticated;

COMMENT ON FUNCTION public.create_member_event(text, date, text, text, numeric, boolean, text, boolean) IS
  'Event Passport "Add an event": private (only the creator) or public (published at once after the checks). Returns {result: created|duplicate, race}. HYROX races and powerlifting meets have no distance. 10 calls/day (PT429).';
COMMENT ON FUNCTION public.list_member_events(date, date, text, text, integer) IS
  'Event Passport: public events people added, by date; never says who added one. authenticated only.';
COMMENT ON FUNCTION public.remove_member_event(uuid) IS
  'The creator deletes a private event (deleted) or takes a public one down (hidden).';
COMMENT ON COLUMN public.event_instances.approval_status IS
  'pending (create_user_race, older apps, waits for review) | approved (public) | rejected (refused, reported or taken down) | private (only its creator).';

NOTIFY pgrst, 'reload schema';
COMMIT;
