-- Forward only: race-day kits. A small race prints a QR code for its finish line; people who scan
-- it claim that race's medal in Event Passport.
--
-- Against false claims:
--   * a kit does nothing until Saker approves it (website /ops), so nobody can pose as an organizer;
--   * the QR code carries a random code (50 bits) that exists only from approval on. The organizer
--     can replace it, which stops the old one, or close the kit;
--   * it works from race day until the end of the next day, in the race's own time zone;
--   * one claim for each account, and no more claims than the expected finishers plus a margin;
--   * 20 wrong codes in a day and the account waits. A wrong code, an unknown kit and a kit that is
--     not approved all give the same answer.
-- A claim says "this account scanned the code". It never sets a result as verified.
--
-- Medal art is made for a distance, never for a runner: approving a kit queues at most eight.
--
-- Tables
--   public.race_day_kits    one kit; its host reads their own rows, no client writes.
--   public.race_day_claims  who claimed; each person reads their own rows, no client writes. The
--                           host sees a count, never names.
--   private.race_day_wrong_codes  wrong codes of the last day, for the limit.
--   All rows go with the account. A kit also takes its claims with it.
--
-- App functions (authenticated)
--   request_race_day_kit(race id, organizer, note, expected finishers) -> kit
--   my_race_day_kits() -> [kit]
--   change_race_day_kit(kit id, 'new_code' | 'close') -> kit
--   race_day_finish(kit id, code, distance id = NULL) -> {state, organizer, race, open, distance_id}
--     state: invalid | wait | early | open | over | full | claimed. Without a distance it only
--     looks; with one it claims.
-- Website functions (service_role): admin_race_day_kits(), admin_decide_race_day_kit(kit, decision).
--
-- A race id is race_catalog.id or uei-<event_instances.id>, as in the app.
-- Undo: drop the eleven functions and the three tables.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.race_day_kits (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id            uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  race_id            text NOT NULL CHECK (race_id ~ '^(rsu|cur)-[a-z0-9-]{1,120}$|^uei-[0-9a-f-]{36}$'),
  organizer          text NOT NULL CHECK (char_length(organizer) BETWEEN 2 AND 80),
  note               text CHECK (char_length(note) <= 500),
  expected_finishers integer NOT NULL CHECK (expected_finishers BETWEEN 1 AND 5000),
  status             text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'closed')),
  code               text CHECK (code ~ '^[2-9A-HJ-NP-Z]{10}$'),
  created_at         timestamptz NOT NULL DEFAULT now(),
  decided_at         timestamptz,
  CONSTRAINT race_day_kits_code_when_approved CHECK ((status = 'approved') = (code IS NOT NULL))
);
CREATE UNIQUE INDEX race_day_kits_one_approved ON public.race_day_kits (race_id) WHERE status = 'approved';
CREATE UNIQUE INDEX race_day_kits_one_live_per_host ON public.race_day_kits (host_id, race_id)
  WHERE status IN ('pending', 'approved');
CREATE INDEX race_day_kits_host_idx ON public.race_day_kits (host_id, created_at DESC);

CREATE TABLE public.race_day_claims (
  kit_id      uuid NOT NULL REFERENCES public.race_day_kits (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  distance_id text NOT NULL CHECK (char_length(distance_id) BETWEEN 1 AND 160),
  claimed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kit_id, user_id)
);
CREATE INDEX race_day_claims_user_idx ON public.race_day_claims (user_id);

CREATE TABLE private.race_day_wrong_codes (
  user_id  uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  tried_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX race_day_wrong_codes_user_idx ON private.race_day_wrong_codes (user_id, tried_at);

ALTER TABLE public.race_day_kits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.race_day_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.race_day_wrong_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.race_day_kits, public.race_day_claims, private.race_day_wrong_codes
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.race_day_kits, public.race_day_claims TO authenticated;
CREATE POLICY race_day_kits_own ON public.race_day_kits
  FOR SELECT TO authenticated USING (host_id = (SELECT auth.uid()));
CREATE POLICY race_day_claims_own ON public.race_day_claims
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

-- Helpers -------------------------------------------------------------------------------------

CREATE FUNCTION private.race_day_new_code()
RETURNS text LANGUAGE sql VOLATILE SET search_path = '' AS $function$
  SELECT string_agg(substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ', (get_byte(r.bytes, i) & 31) + 1, 1), '')
    FROM (SELECT extensions.gen_random_bytes(10) AS bytes) AS r, generate_series(0, 9) AS i;
$function$;

-- The race behind an id, in the app's catalog shape; NULL when it is not listed. A race someone
-- added counts once Saker approved it, and before that only for p_host, who added it.
CREATE FUNCTION private.race_day_race(p_race_id text, p_host uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
BEGIN
  IF p_race_id ~ '^(rsu|cur)-' THEN
    RETURN (SELECT private.saker_race_catalog_json(r.id)
              FROM public.race_catalog AS r WHERE r.id = p_race_id AND r.is_published);
  END IF;
  IF p_race_id !~ '^uei-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN (
    SELECT jsonb_build_object(
             'id', p_race_id, 'source', 'user', 'name', ei.name,
             'city', pl.city, 'state', pl.state,
             'timezone', COALESCE(ei.timezone_name, pl.timezone),
             'date', to_char(ei.date, 'YYYY-MM-DD'),
             'approval_status', ei.approval_status,
             'events', jsonb_build_array(jsonb_build_object(
               'id', p_race_id || '-' || round(ei.canonical_distance_meters)::text,
               'date', to_char(ei.date, 'YYYY-MM-DD'),
               'sport_key', ei.sport_key,
               'distance_m', round(ei.canonical_distance_meters)::integer)))
      FROM public.event_instances AS ei
      JOIN public.race_places AS pl ON pl.id = ei.place_id
     WHERE ei.id = substr(p_race_id, 5)::uuid
       AND ei.canonical_distance_meters IS NOT NULL
       AND ei.duplicate_of_event_instance_id IS NULL
       AND (ei.approval_status = 'approved'
            OR (ei.approval_status = 'pending' AND ei.created_by_user_id = p_host)));
END;
$function$;

-- Expected finishers plus a quarter, and at least ten more.
CREATE FUNCTION private.race_day_claim_limit(p_expected integer)
RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT p_expected + greatest(10, ceil(p_expected * 0.25)::integer);
$function$;

CREATE FUNCTION private.race_day_kit_json(p_kit uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $function$
  SELECT jsonb_build_object(
           'id', k.id, 'race_id', k.race_id, 'organizer', k.organizer, 'note', k.note,
           'expected_finishers', k.expected_finishers, 'status', k.status, 'code', k.code,
           'claims', (SELECT count(*) FROM public.race_day_claims AS c WHERE c.kit_id = k.id),
           'created_at', k.created_at,
           'race', private.race_day_race(k.race_id, k.host_id))
    FROM public.race_day_kits AS k WHERE k.id = p_kit;
$function$;

CREATE FUNCTION private.race_day_caller()
RETURNS uuid LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.saker_account_access_allowed() THEN
    RAISE EXCEPTION 'Sign in first.' USING ERRCODE = '42501';
  END IF;
  RETURN auth.uid();
END;
$function$;

-- Organizer -----------------------------------------------------------------------------------

CREATE FUNCTION public.request_race_day_kit(
  p_race_id text, p_organizer text, p_note text, p_expected_finishers integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := private.race_day_caller();
  v_organizer text := regexp_replace(btrim(COALESCE(p_organizer, '')), '\s+', ' ', 'g');
  v_note text := nullif(btrim(COALESCE(p_note, '')), '');
  v_race jsonb;
  v_last date;
  v_id uuid;
BEGIN
  -- One request at a time for each account, so the limits below hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('race_day_kit:' || v_uid::text, 0));
  IF char_length(v_organizer) NOT BETWEEN 2 AND 80 THEN
    RAISE EXCEPTION 'Enter who organizes the race, 2 to 80 characters.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'Keep the note under 500 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_expected_finishers IS NULL OR p_expected_finishers NOT BETWEEN 1 AND 5000 THEN
    RAISE EXCEPTION 'Expected finishers must be 1 to 5,000.' USING ERRCODE = '22023';
  END IF;
  v_race := private.race_day_race(p_race_id, v_uid);
  IF v_race IS NULL THEN
    RAISE EXCEPTION 'This race is not in Saker yet. Add it first.' USING ERRCODE = '22023';
  END IF;
  SELECT max((e ->> 'date')::date) INTO v_last FROM jsonb_array_elements(v_race -> 'events') AS e;
  IF v_last IS NULL OR v_last < private.saker_medal_local_today(v_race ->> 'timezone') THEN
    RAISE EXCEPTION 'This race is over.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.race_day_kits AS k
              WHERE k.host_id = v_uid AND k.race_id = p_race_id AND k.status IN ('pending', 'approved')) THEN
    RAISE EXCEPTION 'You already asked for this race.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.race_day_kits AS k
              WHERE k.race_id = p_race_id AND k.status = 'approved') THEN
    RAISE EXCEPTION 'This race already has a finish-line code.' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.race_day_kits AS k
       WHERE k.host_id = v_uid AND k.created_at > now() - interval '1 day') >= 5 THEN
    RAISE EXCEPTION USING ERRCODE = 'PT429', MESSAGE = 'Too many requests today. Try again tomorrow.';
  END IF;
  INSERT INTO public.race_day_kits (host_id, race_id, organizer, note, expected_finishers)
  VALUES (v_uid, p_race_id, v_organizer, v_note, p_expected_finishers)
  RETURNING id INTO v_id;
  RETURN private.race_day_kit_json(v_id);
END;
$function$;

CREATE FUNCTION public.my_race_day_kits()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := private.race_day_caller();
BEGIN
  RETURN COALESCE((
    SELECT jsonb_agg(private.race_day_kit_json(k.id) ORDER BY k.created_at DESC, k.id)
      FROM (SELECT x.id, x.created_at FROM public.race_day_kits AS x
             WHERE x.host_id = v_uid ORDER BY x.created_at DESC LIMIT 50) AS k), '[]'::jsonb);
END;
$function$;

CREATE FUNCTION public.change_race_day_kit(p_kit_id uuid, p_action text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := private.race_day_caller();
BEGIN
  IF p_action = 'new_code' THEN
    UPDATE public.race_day_kits SET code = private.race_day_new_code()
     WHERE id = p_kit_id AND host_id = v_uid AND status = 'approved';
  ELSIF p_action = 'close' THEN
    UPDATE public.race_day_kits SET status = 'closed', code = NULL
     WHERE id = p_kit_id AND host_id = v_uid AND status IN ('pending', 'approved');
  ELSE
    RAISE EXCEPTION 'Unknown action.' USING ERRCODE = '22023';
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This kit can no longer be changed.' USING ERRCODE = '22023';
  END IF;
  RETURN private.race_day_kit_json(p_kit_id);
END;
$function$;

-- Runner --------------------------------------------------------------------------------------

CREATE FUNCTION public.race_day_finish(p_kit_id uuid, p_code text, p_distance_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := private.race_day_caller();
  v_code text := upper(regexp_replace(COALESCE(p_code, ''), '[^0-9A-Za-z]', '', 'g'));
  v_kit public.race_day_kits%ROWTYPE;
  v_race jsonb;
  v_today date;
  v_open text[];
  v_first date;
  v_claimed text;
  v_state text;
BEGIN
  DELETE FROM private.race_day_wrong_codes AS w
   WHERE w.user_id = v_uid AND w.tried_at < now() - interval '1 day';
  IF (SELECT count(*) FROM private.race_day_wrong_codes AS w WHERE w.user_id = v_uid) >= 20 THEN
    RETURN jsonb_build_object('state', 'wait');
  END IF;

  -- The row lock keeps two last claims from both passing the limit.
  IF p_distance_id IS NULL THEN
    SELECT * INTO v_kit FROM public.race_day_kits AS k WHERE k.id = p_kit_id;
  ELSE
    SELECT * INTO v_kit FROM public.race_day_kits AS k WHERE k.id = p_kit_id FOR UPDATE;
  END IF;
  IF v_kit.status = 'approved' AND v_kit.code = v_code THEN
    v_race := private.race_day_race(v_kit.race_id);
  END IF;
  IF v_race IS NULL THEN
    INSERT INTO private.race_day_wrong_codes (user_id) VALUES (v_uid);
    RETURN jsonb_build_object('state', 'invalid');
  END IF;

  v_today := private.saker_medal_local_today(v_race ->> 'timezone');
  SELECT array_agg(e ->> 'id') FILTER (WHERE v_today BETWEEN (e ->> 'date')::date AND (e ->> 'date')::date + 1),
         min((e ->> 'date')::date)
    INTO v_open, v_first
    FROM jsonb_array_elements(v_race -> 'events') AS e;
  SELECT c.distance_id INTO v_claimed
    FROM public.race_day_claims AS c WHERE c.kit_id = v_kit.id AND c.user_id = v_uid;

  v_state := CASE
    WHEN v_claimed IS NOT NULL THEN 'claimed'
    WHEN v_open IS NULL AND v_today < v_first THEN 'early'
    WHEN v_open IS NULL THEN 'over'
    WHEN (SELECT count(*) FROM public.race_day_claims AS c WHERE c.kit_id = v_kit.id)
         >= private.race_day_claim_limit(v_kit.expected_finishers) THEN 'full'
    ELSE 'open' END;

  IF v_state = 'open' AND p_distance_id IS NOT NULL THEN
    IF NOT p_distance_id = ANY (v_open) THEN
      RAISE EXCEPTION 'Pick a distance that runs today.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.race_day_claims (kit_id, user_id, distance_id)
    VALUES (v_kit.id, v_uid, p_distance_id);
    v_state := 'claimed';
    v_claimed := p_distance_id;
  END IF;

  RETURN jsonb_build_object(
    'state', v_state, 'organizer', v_kit.organizer, 'race', v_race,
    'open', to_jsonb(COALESCE(v_open, '{}')), 'distance_id', v_claimed);
END;
$function$;

-- Website /ops --------------------------------------------------------------------------------

CREATE FUNCTION public.admin_race_day_kits()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  -- The code stays with the organizer.
  RETURN COALESCE((
    SELECT jsonb_agg((private.race_day_kit_json(k.id) - 'code') || jsonb_build_object('host_id', k.host_id)
                     ORDER BY (k.status = 'pending') DESC, k.created_at DESC, k.id)
      FROM (SELECT x.id, x.host_id, x.status, x.created_at FROM public.race_day_kits AS x
             ORDER BY (x.status = 'pending') DESC, x.created_at DESC LIMIT 100) AS k), '[]'::jsonb);
END;
$function$;

CREATE FUNCTION public.admin_decide_race_day_kit(p_kit_id uuid, p_decision text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_kit public.race_day_kits%ROWTYPE;
  v_race jsonb;
  v_queued integer := 0;
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject', 'close') THEN
    RAISE EXCEPTION 'Unknown decision.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_kit FROM public.race_day_kits AS k WHERE k.id = p_kit_id FOR UPDATE;
  IF v_kit.id IS NULL
     OR v_kit.status <> (CASE p_decision WHEN 'close' THEN 'approved' ELSE 'pending' END) THEN
    RETURN jsonb_build_object('result', 'already_decided');
  END IF;

  IF p_decision <> 'approve' THEN
    UPDATE public.race_day_kits
       SET status = CASE p_decision WHEN 'close' THEN 'closed' ELSE 'rejected' END,
           code = NULL, decided_at = now()
     WHERE id = v_kit.id;
    RETURN jsonb_build_object('result', 'done', 'medals_queued', 0);
  END IF;

  v_race := private.race_day_race(v_kit.race_id);
  IF v_race IS NULL THEN
    RETURN jsonb_build_object('result', 'race_not_approved');
  END IF;
  IF EXISTS (SELECT 1 FROM public.race_day_kits AS k
              WHERE k.race_id = v_kit.race_id AND k.status = 'approved') THEN
    RETURN jsonb_build_object('result', 'race_has_kit');
  END IF;
  UPDATE public.race_day_kits
     SET status = 'approved', code = private.race_day_new_code(), decided_at = now()
   WHERE id = v_kit.id;

  -- One design for each distance that has none yet.
  INSERT INTO public.race_medals (medal_key, race_year_id, priority, needed_by, requested_count)
  SELECT d.medal_key, d.race_year_id, 0, d.race_date, 0
    FROM (SELECT e.value ->> 'id' AS medal_key, s.race_year_id, s.race_date
            FROM jsonb_array_elements(v_race -> 'events') WITH ORDINALITY AS e(value, ord)
           CROSS JOIN LATERAL private.saker_medal_source(e.value ->> 'id') AS s
           WHERE s.approved
           ORDER BY e.ord LIMIT 8) AS d
  ON CONFLICT (medal_key) DO NOTHING;
  GET DIAGNOSTICS v_queued = ROW_COUNT;
  RETURN jsonb_build_object('result', 'done', 'medals_queued', v_queued);
END;
$function$;

REVOKE ALL ON FUNCTION private.race_day_new_code(), private.race_day_race(text, uuid),
  private.race_day_claim_limit(integer), private.race_day_kit_json(uuid), private.race_day_caller(),
  public.request_race_day_kit(text, text, text, integer), public.my_race_day_kits(),
  public.change_race_day_kit(uuid, text), public.race_day_finish(uuid, text, text),
  public.admin_race_day_kits(), public.admin_decide_race_day_kit(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_race_day_kit(text, text, text, integer),
  public.my_race_day_kits(), public.change_race_day_kit(uuid, text),
  public.race_day_finish(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_race_day_kits(),
  public.admin_decide_race_day_kit(uuid, text) TO service_role;

COMMENT ON TABLE public.race_day_kits IS
  'Finish-line QR kits for small races. Asked for in the app, approved in the website admin area; the code exists only while approved.';
COMMENT ON TABLE public.race_day_claims IS
  'Accounts that scanned a race''s finish-line code. Proof of the scan only, never of a result.';
COMMENT ON TABLE private.race_day_wrong_codes IS
  'Wrong finish-line codes of the last day for each account, for the limit of 20.';

NOTIFY pgrst, 'reload schema';
COMMIT;
