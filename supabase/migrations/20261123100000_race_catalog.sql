-- Forward only: Event Passport medal queue, Phase 1 "server catalog".
-- Plan: audits/EVENT_PASSPORT_MEDAL_QUEUE_PLAN_2026-11-22.md (Phase 1, items 2, 3 and 6).
--
-- 1. Historical race catalog (AZ + CA, 2022..2027), separate from official_events.
--    official_events has readers that would surface bulk rows (two published-row searches in
--    the app, the progression engine's official_events_only milestone, website ops pages and a
--    baseline view joining parent rows), so the catalog lives in two lean tables:
--      public.race_catalog            one row per race-year
--      public.race_catalog_distances  one row per distance; id = the medal key
--    Ids are opaque to the app and owned by scripts/collectibles/runsignup_import.mjs:
--      race-year: rsu-<race_id> (the year in the bundled JSON), rsu-<race_id>-y<yyyy> (other
--                 years), cur-<curated id> (curated ids already carry the year)
--      distance:  rsu-<race_id>-<event_id> or the curated distance id.
--    Rows are written only by the owner's service-key script
--    (scripts/collectibles/upsert_catalog.mjs). authenticated may read published rows, directly
--    or through public.search_race_catalog; anon gets nothing, so the cached catalog cannot be
--    scraped with the public key.
--
--    Backup: both catalog tables can be re-imported, so they are meant to be left out of the
--    6-hourly R2 data dump (scripts/release/supabase_backup_dump.sh and take_local_backup.ps1:
--    add -x public.race_catalog -x public.race_catalog_distances to the --data-only dump).
--    The schema dump still carries them. race_places, event_instances and the rate-limit
--    tables stay in the backup.
--
-- 2. User-added races ("Can't find it?") on public.event_instances:
--      * public.race_places: known towns (AZ + CA), seeded from the bundled catalogs' distinct
--        city/state pairs (scripts/collectibles/generate_race_places.mjs). Read-only for
--        authenticated.
--      * event_instances.place_id (nullable; NULL on every row that existed before this
--        migration), approval_status pending|approved|rejected, approved_at.
--      * Existing rows are backfilled to approval_status = 'approved' by the column default and
--        keep exactly their current visibility: the new SELECT policy only matches rows with a
--        place_id, which no existing row has, and no existing policy changes.
--      * A user-added race (place_id set) is visible only to its creator (existing policy:
--        official_event_id IS NULL AND created_by_user_id = auth.uid()) until the owner approves
--        it; then every authenticated user sees it. Two users adding the same race never makes
--        it public: the later row is linked to the earlier one through
--        duplicate_of_event_instance_id for the owner's review.
--      * A guard trigger keeps approval in the owner's hands: client inserts with a place_id are
--        always pending, clients cannot change approval_status, approved_at or place_id, and an
--        approved user race cannot be edited or deleted by its creator.
--      * public.create_user_race validates input, runs duplicate detection (same date, same
--        place, pg_trgm similarity > 0.5 against approved user races, the caller's own pending
--        races and the published race_catalog) and returns either the new instance or the
--        match. Rate limited with the PT429 pattern: 10 calls per day (private.social_rate_limits
--        action 'race_add'), plus the existing 3-per-hour event_instances limit surfaced as PT429.
--
--    Approval is an owner SQL action, not an app call (SQL editor, postgres role):
--      -- review
--      SELECT id, name, date, place_id, canonical_distance_meters, sport_key,
--             duplicate_of_event_instance_id, created_by_user_id, created_at
--        FROM public.event_instances
--       WHERE approval_status = 'pending' ORDER BY created_at;
--      -- approve one race (its duplicates stay linked and private to their creators)
--      UPDATE public.event_instances
--         SET approval_status = 'approved', approved_at = now()
--       WHERE id = '<uuid>' AND approval_status = 'pending' AND duplicate_of_event_instance_id IS NULL;
--      -- reject one race (stays visible to its creator only, never enters the medal queue)
--      UPDATE public.event_instances SET approval_status = 'rejected', approved_at = NULL
--       WHERE id = '<uuid>' AND approval_status = 'pending';
--      -- merge a pending duplicate into an approved race
--      UPDATE public.event_instances SET duplicate_of_event_instance_id = '<approved uuid>'
--       WHERE id = '<duplicate uuid>';
--
-- pg_trgm and unaccent are installed in schema public by the production baseline. unaccent()
-- is not IMMUTABLE, so names are normalised with the same translate() table as the food
-- catalog (lower case, Latin accents folded, anything but a-z0-9 becomes one space).
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- Helpers ----------------------------------------------------------------------------------

CREATE FUNCTION private.saker_race_name_normalize(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = '' AS $function$
  SELECT pg_catalog.btrim(pg_catalog.regexp_replace(
    pg_catalog.translate(pg_catalog.lower(p_value),
      'àáâãäåāăąçćčèéêëēėęěìíîïīįñńňòóôõöōőùúûüūůűųýÿžźż',
      'aaaaaaaaaccceeeeeeeeiiiiiinnnooooooouuuuuuuuyyzzz'),
    '[^a-z0-9]+', ' ', 'g'));
$function$;

CREATE FUNCTION private.saker_race_catalog_touch()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $function$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$function$;

-- 1. Catalog tables --------------------------------------------------------------------------

CREATE TABLE public.race_catalog (
  id             text PRIMARY KEY CHECK (id ~ '^(rsu|cur)-[a-z0-9-]{1,120}$'),
  source         text NOT NULL CHECK (source ~ '^[a-z0-9_]{1,40}$'),
  source_race_id text NOT NULL CHECK (char_length(source_race_id) BETWEEN 1 AND 120),
  name           text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 300),
  -- Same expression as private.saker_race_name_normalize (inlined: a generated column cannot
  -- call a function the writing role has no EXECUTE on).
  name_search    text GENERATED ALWAYS AS (btrim(regexp_replace(
                   translate(lower(name),
                     'àáâãäåāăąçćčèéêëēėęěìíîïīįñńňòóôõöōőùúûüūůűųýÿžźż',
                     'aaaaaaaaaccceeeeeeeeiiiiiinnnooooooouuuuuuuuyyzzz'),
                   '[^a-z0-9]+', ' ', 'g'))) STORED,
  city           text CHECK (city IS NULL OR char_length(city) BETWEEN 1 AND 120),
  state          text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  timezone       text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 64),
  date           date NOT NULL CHECK (date BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  url            text CHECK (url IS NULL OR (char_length(url) <= 2000 AND url ~ '^https?://')),
  theme          text NOT NULL CHECK (theme ~ '^[a-z_]{1,40}$'),
  is_published   boolean NOT NULL DEFAULT true,
  imported_at    timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX race_catalog_name_search_trgm ON public.race_catalog
  USING gin (name_search public.gin_trgm_ops);
CREATE INDEX race_catalog_state_date_idx ON public.race_catalog (state, date);

CREATE TABLE public.race_catalog_distances (
  id           text PRIMARY KEY CHECK (id ~ '^(rsu|cur)-[a-z0-9-]{1,120}$'),
  race_id      text NOT NULL REFERENCES public.race_catalog (id) ON DELETE CASCADE ON UPDATE CASCADE,
  name         text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 300),
  date         date NOT NULL CHECK (date BETWEEN DATE '2000-01-01' AND DATE '2100-12-31'),
  start_local  text CHECK (start_local IS NULL OR start_local ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  start_at_utc timestamptz,
  event_type   text NOT NULL CHECK (event_type ~ '^[a-z0-9_]{1,40}$'),
  sport        text NOT NULL CHECK (sport IN ('running', 'walking', 'cycling', 'multisport')),
  sport_key    text NOT NULL CHECK (sport_key ~ '^[a-z0-9_]{1,40}$'),
  distance_m   integer CHECK (distance_m IS NULL OR distance_m BETWEEN 1 AND 2000000),
  distance_raw text CHECK (distance_raw IS NULL OR char_length(distance_raw) <= 60),
  medal_label  text NOT NULL CHECK (char_length(medal_label) BETWEEN 1 AND 16),
  tier         text NOT NULL CHECK (tier IN ('short', 'half', 'marathon', 'ultra', 'ride', 'tri')),
  theme        text NOT NULL CHECK (theme ~ '^[a-z_]{1,40}$'),
  imported_at  timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX race_catalog_distances_race_idx ON public.race_catalog_distances (race_id);

CREATE TRIGGER race_catalog_touch BEFORE UPDATE ON public.race_catalog
  FOR EACH ROW EXECUTE FUNCTION private.saker_race_catalog_touch();
CREATE TRIGGER race_catalog_distances_touch BEFORE UPDATE ON public.race_catalog_distances
  FOR EACH ROW EXECUTE FUNCTION private.saker_race_catalog_touch();

ALTER TABLE public.race_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.race_catalog_distances ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.race_catalog, public.race_catalog_distances
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.race_catalog, public.race_catalog_distances TO authenticated;
-- The owner's import script (scripts/collectibles/upsert_catalog.mjs) upserts with the
-- service-role key; service_role bypasses RLS.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.race_catalog, public.race_catalog_distances
  TO service_role;

CREATE POLICY race_catalog_read_published ON public.race_catalog
  FOR SELECT TO authenticated USING (is_published);
CREATE POLICY race_catalog_distances_read_published ON public.race_catalog_distances
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.race_catalog r
     WHERE r.id = race_catalog_distances.race_id AND r.is_published));
-- No INSERT, UPDATE or DELETE policy and no grant: app roles cannot write the catalog.

-- One race in the shape of the bundled assets/passport/events/*.json race objects, so the app
-- parses search results with CatalogRace.fromJson.
CREATE FUNCTION private.saker_race_catalog_json(p_race_id text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $function$
  SELECT jsonb_build_object(
    'id', r.id,
    'source', r.source,
    'race_id', CASE WHEN r.source = 'runsignup' AND r.source_race_id ~ '^[0-9]{1,15}$'
                    THEN to_jsonb(r.source_race_id::bigint) ELSE to_jsonb(r.source_race_id) END,
    'name', r.name,
    'city', r.city,
    'state', r.state,
    'timezone', r.timezone,
    'url', r.url,
    'date', to_char(r.date, 'YYYY-MM-DD'),
    'theme', r.theme,
    'events', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', d.id,
               'name', d.name,
               'date', to_char(d.date, 'YYYY-MM-DD'),
               'start_local', d.start_local,
               'start_at_utc', to_char(d.start_at_utc AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'event_type', d.event_type,
               'sport', d.sport,
               'sport_key', d.sport_key,
               'distance_m', d.distance_m,
               'distance_raw', d.distance_raw,
               'medal_label', d.medal_label,
               'tier', d.tier,
               'theme', d.theme)
             ORDER BY d.date, COALESCE(d.start_local, ''), COALESCE(d.distance_m, 0), d.id)
        FROM public.race_catalog_distances d
       WHERE d.race_id = r.id), '[]'::jsonb))
  FROM public.race_catalog r
  WHERE r.id = p_race_id;
$function$;

-- Search: a race matches when any query word (up to 8, a trailing plural "s" trimmed) is a
-- substring of name_search, or the whole query passes pg_trgm's word-similarity threshold.
-- Ranked by words matched in name + city, then name prefix, then word similarity, then date.
-- p_q may be empty only when a state or date filter narrows the list (browse mode, by date).
-- Limit is clamped to 1..50; the query is capped at 200 characters.
CREATE FUNCTION public.search_race_catalog(
  p_q text,
  p_state text DEFAULT NULL,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_limit integer DEFAULT 25
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_query text;
  v_state text;
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 50);
  v_patterns text[];
  v_result jsonb;
BEGIN
  -- Explicit caller validation (AGENTS.md): only a signed-in app user, never anon.
  IF auth.uid() IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to search races.' USING ERRCODE = '42501';
  END IF;
  IF p_q IS NOT NULL AND char_length(p_q) > 200 THEN
    RAISE EXCEPTION 'Race search must be at most 200 characters.' USING ERRCODE = '22023';
  END IF;
  v_query := NULLIF(private.saker_race_name_normalize(COALESCE(p_q, '')), '');
  IF v_query IS NOT NULL AND char_length(v_query) < 2 THEN
    RAISE EXCEPTION 'Race search must be at least 2 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_state IS NOT NULL AND p_state !~ '^[A-Za-z]{2}$' THEN
    RAISE EXCEPTION 'State must be a two-letter code.' USING ERRCODE = '22023';
  END IF;
  v_state := upper(p_state);
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    RAISE EXCEPTION 'The start date must not be after the end date.' USING ERRCODE = '22023';
  END IF;
  IF v_query IS NULL AND v_state IS NULL AND p_from IS NULL AND p_to IS NULL THEN
    RAISE EXCEPTION 'Enter a race name, or pick a state or dates.' USING ERRCODE = '22023';
  END IF;

  IF v_query IS NOT NULL THEN
    SELECT array_agg(DISTINCT '%' || CASE WHEN char_length(word) >= 4 AND word LIKE '%s'
                                          THEN left(word, -1) ELSE word END || '%')
      INTO v_patterns
      FROM (SELECT word FROM unnest(string_to_array(v_query, ' ')) AS word LIMIT 8) words;
  END IF;

  SELECT COALESCE(jsonb_agg(private.saker_race_catalog_json(m.id) ORDER BY m.ord), '[]'::jsonb)
    INTO v_result
    FROM (
      SELECT r.id,
             row_number() OVER (ORDER BY
               (SELECT count(*) FROM unnest(v_patterns) AS pattern
                 WHERE (r.name_search || ' ' || COALESCE(private.saker_race_name_normalize(r.city), ''))
                       LIKE pattern) DESC,
               (v_query IS NOT NULL AND r.name_search LIKE v_query || '%') DESC,
               CASE WHEN v_query IS NULL THEN 0
                    ELSE public.word_similarity(v_query, r.name_search) END DESC,
               r.date,
               r.name,
               r.id) AS ord
        FROM public.race_catalog r
       WHERE r.is_published
         AND (v_state IS NULL OR r.state = v_state)
         AND (p_from IS NULL OR r.date >= p_from)
         AND (p_to IS NULL OR r.date <= p_to)
         AND (v_query IS NULL
              OR r.name_search LIKE ANY (v_patterns)
              OR v_query OPERATOR(public.<%) r.name_search)
       ORDER BY ord
       LIMIT v_limit
    ) m;
  RETURN v_result;
END;
$function$;

-- 2. Known places ----------------------------------------------------------------------------

CREATE TABLE public.race_places (
  id         text PRIMARY KEY CHECK (id ~ '^[a-z]{2}-[a-z0-9-]{1,80}$'),
  city       text NOT NULL CHECK (char_length(btrim(city)) BETWEEN 1 AND 120),
  state      text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  timezone   text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 64),
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX race_places_state_city_key ON public.race_places (state, lower(city));

ALTER TABLE public.race_places ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.race_places FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.race_places TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.race_places TO service_role;
CREATE POLICY race_places_read_active ON public.race_places
  FOR SELECT TO authenticated USING (is_active);

-- Seed: distinct city/state pairs of assets/passport/events/events_az.json and events_ca.json
-- (node scripts/collectibles/generate_race_places.mjs).
INSERT INTO public.race_places (id, city, state, timezone) VALUES
  ('az-anthem', 'Anthem', 'AZ', 'America/Phoenix'),
  ('az-avondale', 'Avondale', 'AZ', 'America/Phoenix'),
  ('az-buckeye', 'Buckeye', 'AZ', 'America/Phoenix'),
  ('az-chandler', 'Chandler', 'AZ', 'America/Phoenix'),
  ('az-chinle', 'Chinle', 'AZ', 'America/Phoenix'),
  ('az-fort-mcdowell', 'Fort McDowell', 'AZ', 'America/Phoenix'),
  ('az-fountain-hills', 'Fountain Hills', 'AZ', 'America/Phoenix'),
  ('az-gilbert', 'Gilbert', 'AZ', 'America/Phoenix'),
  ('az-glendale', 'Glendale', 'AZ', 'America/Phoenix'),
  ('az-goodyear', 'Goodyear', 'AZ', 'America/Phoenix'),
  ('az-indian-wells', 'Indian Wells', 'AZ', 'America/Denver'),
  ('az-kingman', 'Kingman', 'AZ', 'America/Phoenix'),
  ('az-lake-havasu-city', 'Lake Havasu City', 'AZ', 'America/Phoenix'),
  ('az-marana', 'Marana', 'AZ', 'America/Phoenix'),
  ('az-maricopa', 'Maricopa', 'AZ', 'America/Phoenix'),
  ('az-mesa', 'Mesa', 'AZ', 'America/Phoenix'),
  ('az-peoria', 'Peoria', 'AZ', 'America/Phoenix'),
  ('az-phoenix', 'Phoenix', 'AZ', 'America/Phoenix'),
  ('az-pima', 'Pima', 'AZ', 'America/Phoenix'),
  ('az-prescott', 'Prescott', 'AZ', 'America/Phoenix'),
  ('az-rock-point', 'Rock Point', 'AZ', 'America/Denver'),
  ('az-sahuarita', 'Sahuarita', 'AZ', 'America/Phoenix'),
  ('az-san-carlos', 'San Carlos', 'AZ', 'America/Phoenix'),
  ('az-scottsdale', 'Scottsdale', 'AZ', 'America/Phoenix'),
  ('az-sedona', 'Sedona', 'AZ', 'America/Phoenix'),
  ('az-superior', 'Superior', 'AZ', 'America/Phoenix'),
  ('az-teec-nos-pos', 'Teec Nos Pos', 'AZ', 'America/Denver'),
  ('az-tempe', 'Tempe', 'AZ', 'America/Phoenix'),
  ('az-tucson', 'Tucson', 'AZ', 'America/Phoenix'),
  ('az-vail', 'Vail', 'AZ', 'America/Phoenix'),
  ('az-yuma', 'Yuma', 'AZ', 'America/Phoenix'),
  ('ca-agoura-hills', 'Agoura Hills', 'CA', 'America/Los_Angeles'),
  ('ca-alameda', 'Alameda', 'CA', 'America/Los_Angeles'),
  ('ca-aliso-viejo', 'Aliso Viejo', 'CA', 'America/Los_Angeles'),
  ('ca-altadena', 'Altadena', 'CA', 'America/Los_Angeles'),
  ('ca-american-canyon', 'American Canyon', 'CA', 'America/Los_Angeles'),
  ('ca-anaheim', 'Anaheim', 'CA', 'America/Los_Angeles'),
  ('ca-antioch', 'Antioch', 'CA', 'America/Los_Angeles'),
  ('ca-arcadia', 'Arcadia', 'CA', 'America/Los_Angeles'),
  ('ca-arcata', 'Arcata', 'CA', 'America/Los_Angeles'),
  ('ca-atwater', 'Atwater', 'CA', 'America/Los_Angeles'),
  ('ca-auberry', 'Auberry', 'CA', 'America/Los_Angeles'),
  ('ca-auburn', 'Auburn', 'CA', 'America/Los_Angeles'),
  ('ca-avalon', 'Avalon', 'CA', 'America/Los_Angeles'),
  ('ca-bakersfield', 'Bakersfield', 'CA', 'America/Los_Angeles'),
  ('ca-beaumont', 'Beaumont', 'CA', 'America/Los_Angeles'),
  ('ca-benicia', 'Benicia', 'CA', 'America/Los_Angeles'),
  ('ca-berkeley', 'Berkeley', 'CA', 'America/Los_Angeles'),
  ('ca-big-bear-lake', 'Big Bear Lake', 'CA', 'America/Los_Angeles'),
  ('ca-borrego-springs', 'Borrego Springs', 'CA', 'America/Los_Angeles'),
  ('ca-brea', 'Brea', 'CA', 'America/Los_Angeles'),
  ('ca-browns-valley', 'Browns Valley', 'CA', 'America/Los_Angeles'),
  ('ca-buellton', 'Buellton', 'CA', 'America/Los_Angeles'),
  ('ca-camarillo', 'Camarillo', 'CA', 'America/Los_Angeles'),
  ('ca-canoga-park', 'Canoga Park', 'CA', 'America/Los_Angeles'),
  ('ca-carlsbad', 'Carlsbad', 'CA', 'America/Los_Angeles'),
  ('ca-carmel', 'Carmel', 'CA', 'America/Los_Angeles'),
  ('ca-carmel-by-the-sea', 'Carmel-By-The-Sea', 'CA', 'America/Los_Angeles'),
  ('ca-carmichael', 'Carmichael', 'CA', 'America/Los_Angeles'),
  ('ca-castaic', 'Castaic', 'CA', 'America/Los_Angeles'),
  ('ca-castro-valley', 'Castro Valley', 'CA', 'America/Los_Angeles'),
  ('ca-chico', 'Chico', 'CA', 'America/Los_Angeles'),
  ('ca-chino', 'Chino', 'CA', 'America/Los_Angeles'),
  ('ca-chula-vista', 'Chula Vista', 'CA', 'America/Los_Angeles'),
  ('ca-city-of-industry', 'City of Industry', 'CA', 'America/Los_Angeles'),
  ('ca-claremont', 'Claremont', 'CA', 'America/Los_Angeles'),
  ('ca-clayton', 'Clayton', 'CA', 'America/Los_Angeles'),
  ('ca-clovis', 'Clovis', 'CA', 'America/Los_Angeles'),
  ('ca-commerce', 'Commerce', 'CA', 'America/Los_Angeles'),
  ('ca-concord', 'Concord', 'CA', 'America/Los_Angeles'),
  ('ca-cool', 'Cool', 'CA', 'America/Los_Angeles'),
  ('ca-corona', 'Corona', 'CA', 'America/Los_Angeles'),
  ('ca-coronado', 'Coronado', 'CA', 'America/Los_Angeles'),
  ('ca-costa-mesa', 'Costa Mesa', 'CA', 'America/Los_Angeles'),
  ('ca-covina', 'Covina', 'CA', 'America/Los_Angeles'),
  ('ca-culver-city', 'Culver City', 'CA', 'America/Los_Angeles'),
  ('ca-davis', 'Davis', 'CA', 'America/Los_Angeles'),
  ('ca-delano', 'Delano', 'CA', 'America/Los_Angeles'),
  ('ca-downey', 'Downey', 'CA', 'America/Los_Angeles'),
  ('ca-dublin', 'Dublin', 'CA', 'America/Los_Angeles'),
  ('ca-el-monte', 'El Monte', 'CA', 'America/Los_Angeles'),
  ('ca-el-segundo', 'El Segundo', 'CA', 'America/Los_Angeles'),
  ('ca-el-sobrante', 'El Sobrante', 'CA', 'America/Los_Angeles'),
  ('ca-elk-grove', 'Elk Grove', 'CA', 'America/Los_Angeles'),
  ('ca-encino', 'Encino', 'CA', 'America/Los_Angeles'),
  ('ca-escondido', 'Escondido', 'CA', 'America/Los_Angeles'),
  ('ca-exeter', 'Exeter', 'CA', 'America/Los_Angeles'),
  ('ca-ferndale', 'Ferndale', 'CA', 'America/Los_Angeles'),
  ('ca-fish-camp', 'Fish Camp', 'CA', 'America/Los_Angeles'),
  ('ca-folsom', 'Folsom', 'CA', 'America/Los_Angeles'),
  ('ca-fontana', 'Fontana', 'CA', 'America/Los_Angeles'),
  ('ca-foresthill', 'Foresthill', 'CA', 'America/Los_Angeles'),
  ('ca-fort-bragg', 'Fort Bragg', 'CA', 'America/Los_Angeles'),
  ('ca-fort-irwin', 'Fort Irwin', 'CA', 'America/Los_Angeles'),
  ('ca-fountain-valley', 'Fountain Valley', 'CA', 'America/Los_Angeles'),
  ('ca-fremont', 'Fremont', 'CA', 'America/Los_Angeles'),
  ('ca-fresno', 'Fresno', 'CA', 'America/Los_Angeles'),
  ('ca-friant', 'Friant', 'CA', 'America/Los_Angeles'),
  ('ca-geyserville', 'Geyserville', 'CA', 'America/Los_Angeles'),
  ('ca-glendora', 'Glendora', 'CA', 'America/Los_Angeles'),
  ('ca-goleta', 'Goleta', 'CA', 'America/Los_Angeles'),
  ('ca-granite-bay', 'Granite Bay', 'CA', 'America/Los_Angeles'),
  ('ca-grass-valley', 'Grass Valley', 'CA', 'America/Los_Angeles'),
  ('ca-guerneville', 'Guerneville', 'CA', 'America/Los_Angeles'),
  ('ca-hanford', 'Hanford', 'CA', 'America/Los_Angeles'),
  ('ca-hemet', 'Hemet', 'CA', 'America/Los_Angeles'),
  ('ca-hermosa-beach', 'Hermosa Beach', 'CA', 'America/Los_Angeles'),
  ('ca-highland', 'Highland', 'CA', 'America/Los_Angeles'),
  ('ca-huntington-beach', 'Huntington Beach', 'CA', 'America/Los_Angeles'),
  ('ca-huntington-state-beach', 'Huntington State Beach', 'CA', 'America/Los_Angeles'),
  ('ca-irvine', 'Irvine', 'CA', 'America/Los_Angeles'),
  ('ca-jamestown', 'Jamestown', 'CA', 'America/Los_Angeles'),
  ('ca-keeler', 'Keeler', 'CA', 'America/Los_Angeles'),
  ('ca-kerman', 'Kerman', 'CA', 'America/Los_Angeles'),
  ('ca-la-crescenta', 'La Crescenta', 'CA', 'America/Los_Angeles'),
  ('ca-la-habra', 'La Habra', 'CA', 'America/Los_Angeles'),
  ('ca-la-jolla', 'La Jolla', 'CA', 'America/Los_Angeles'),
  ('ca-la-mirada', 'La Mirada', 'CA', 'America/Los_Angeles'),
  ('ca-laguna-beach', 'Laguna Beach', 'CA', 'America/Los_Angeles'),
  ('ca-laguna-hills', 'Laguna Hills', 'CA', 'America/Los_Angeles'),
  ('ca-lake-forest', 'Lake Forest', 'CA', 'America/Los_Angeles'),
  ('ca-lake-view-terrace', 'Lake View Terrace', 'CA', 'America/Los_Angeles'),
  ('ca-lakeshore', 'Lakeshore', 'CA', 'America/Los_Angeles'),
  ('ca-lakewood', 'Lakewood', 'CA', 'America/Los_Angeles'),
  ('ca-las-vegas', 'Las Vegas', 'CA', 'America/Los_Angeles'),
  ('ca-lebec', 'Lebec', 'CA', 'America/Los_Angeles'),
  ('ca-lincoln', 'Lincoln', 'CA', 'America/Los_Angeles'),
  ('ca-livermore', 'Livermore', 'CA', 'America/Los_Angeles'),
  ('ca-loma-linda', 'Loma Linda', 'CA', 'America/Los_Angeles'),
  ('ca-long-beach', 'Long Beach', 'CA', 'America/Los_Angeles'),
  ('ca-los-angeles', 'Los Angeles', 'CA', 'America/Los_Angeles'),
  ('ca-los-gatos', 'Los Gatos', 'CA', 'America/Los_Angeles'),
  ('ca-lynwood', 'Lynwood', 'CA', 'America/Los_Angeles'),
  ('ca-madera', 'Madera', 'CA', 'America/Los_Angeles'),
  ('ca-manhattan-beach', 'Manhattan Beach', 'CA', 'America/Los_Angeles'),
  ('ca-manteca', 'Manteca', 'CA', 'America/Los_Angeles'),
  ('ca-marina-del-rey', 'Marina Del Rey', 'CA', 'America/Los_Angeles'),
  ('ca-marysville', 'Marysville', 'CA', 'America/Los_Angeles'),
  ('ca-meadow-vista', 'Meadow Vista', 'CA', 'America/Los_Angeles'),
  ('ca-mendocino', 'Mendocino', 'CA', 'America/Los_Angeles'),
  ('ca-menlo-park', 'Menlo Park', 'CA', 'America/Los_Angeles'),
  ('ca-merced', 'Merced', 'CA', 'America/Los_Angeles'),
  ('ca-mission-viejo', 'Mission Viejo', 'CA', 'America/Los_Angeles'),
  ('ca-modesto', 'Modesto', 'CA', 'America/Los_Angeles'),
  ('ca-moorpark', 'Moorpark', 'CA', 'America/Los_Angeles'),
  ('ca-moraga', 'Moraga', 'CA', 'America/Los_Angeles'),
  ('ca-morgan-hill', 'Morgan Hill', 'CA', 'America/Los_Angeles'),
  ('ca-mountain-view', 'Mountain View', 'CA', 'America/Los_Angeles'),
  ('ca-murphys', 'Murphys', 'CA', 'America/Los_Angeles'),
  ('ca-murrieta', 'Murrieta', 'CA', 'America/Los_Angeles'),
  ('ca-napa', 'Napa', 'CA', 'America/Los_Angeles'),
  ('ca-newbury-park', 'Newbury Park', 'CA', 'America/Los_Angeles'),
  ('ca-nipomo', 'Nipomo', 'CA', 'America/Los_Angeles'),
  ('ca-norwalk', 'Norwalk', 'CA', 'America/Los_Angeles'),
  ('ca-novato', 'Novato', 'CA', 'America/Los_Angeles'),
  ('ca-oakdale', 'Oakdale', 'CA', 'America/Los_Angeles'),
  ('ca-oakland', 'Oakland', 'CA', 'America/Los_Angeles'),
  ('ca-oceanside', 'Oceanside', 'CA', 'America/Los_Angeles'),
  ('ca-olympic-valley', 'Olympic Valley', 'CA', 'America/Los_Angeles'),
  ('ca-oroville', 'Oroville', 'CA', 'America/Los_Angeles'),
  ('ca-oxnard', 'Oxnard', 'CA', 'America/Los_Angeles'),
  ('ca-pacific-grove', 'Pacific Grove', 'CA', 'America/Los_Angeles'),
  ('ca-pacifica', 'Pacifica', 'CA', 'America/Los_Angeles'),
  ('ca-palm-desert', 'Palm Desert', 'CA', 'America/Los_Angeles'),
  ('ca-palm-springs', 'Palm Springs', 'CA', 'America/Los_Angeles'),
  ('ca-palmdale', 'Palmdale', 'CA', 'America/Los_Angeles'),
  ('ca-pasadena', 'Pasadena', 'CA', 'America/Los_Angeles'),
  ('ca-paso-robles', 'Paso Robles', 'CA', 'America/Los_Angeles'),
  ('ca-penn-valley', 'Penn Valley', 'CA', 'America/Los_Angeles'),
  ('ca-perris', 'Perris', 'CA', 'America/Los_Angeles'),
  ('ca-pico-rivera', 'Pico Rivera', 'CA', 'America/Los_Angeles'),
  ('ca-pilot-hill', 'Pilot Hill', 'CA', 'America/Los_Angeles'),
  ('ca-placerville', 'Placerville', 'CA', 'America/Los_Angeles'),
  ('ca-pleasanton', 'Pleasanton', 'CA', 'America/Los_Angeles'),
  ('ca-pomona', 'Pomona', 'CA', 'America/Los_Angeles'),
  ('ca-porterville', 'Porterville', 'CA', 'America/Los_Angeles'),
  ('ca-ramona', 'Ramona', 'CA', 'America/Los_Angeles'),
  ('ca-rancho-palos-verdes', 'Rancho Palos Verdes', 'CA', 'America/Los_Angeles'),
  ('ca-raymond', 'Raymond', 'CA', 'America/Los_Angeles'),
  ('ca-redding', 'Redding', 'CA', 'America/Los_Angeles'),
  ('ca-redlands', 'Redlands', 'CA', 'America/Los_Angeles'),
  ('ca-redondo-beach', 'Redondo Beach', 'CA', 'America/Los_Angeles'),
  ('ca-reedley', 'Reedley', 'CA', 'America/Los_Angeles'),
  ('ca-riverside', 'Riverside', 'CA', 'America/Los_Angeles'),
  ('ca-rocklin', 'Rocklin', 'CA', 'America/Los_Angeles'),
  ('ca-rodeo', 'Rodeo', 'CA', 'America/Los_Angeles'),
  ('ca-roseville', 'Roseville', 'CA', 'America/Los_Angeles'),
  ('ca-rushtown', 'Rushtown', 'CA', 'America/Los_Angeles'),
  ('ca-sacramento', 'Sacramento', 'CA', 'America/Los_Angeles'),
  ('ca-salinas', 'Salinas', 'CA', 'America/Los_Angeles'),
  ('ca-san-carlos', 'San Carlos', 'CA', 'America/Los_Angeles'),
  ('ca-san-clemente', 'San Clemente', 'CA', 'America/Los_Angeles'),
  ('ca-san-diego', 'San Diego', 'CA', 'America/Los_Angeles'),
  ('ca-san-dimas', 'San Dimas', 'CA', 'America/Los_Angeles'),
  ('ca-san-francisco', 'San Francisco', 'CA', 'America/Los_Angeles'),
  ('ca-san-jose', 'San Jose', 'CA', 'America/Los_Angeles'),
  ('ca-san-juan-bautista', 'San Juan Bautista', 'CA', 'America/Los_Angeles'),
  ('ca-san-mateo', 'San Mateo', 'CA', 'America/Los_Angeles'),
  ('ca-san-miguel', 'San Miguel', 'CA', 'America/Los_Angeles'),
  ('ca-san-pedro', 'San Pedro', 'CA', 'America/Los_Angeles'),
  ('ca-san-rafael', 'San Rafael', 'CA', 'America/Los_Angeles'),
  ('ca-san-simeon', 'San Simeon', 'CA', 'America/Los_Angeles'),
  ('ca-san-ysidro', 'San Ysidro', 'CA', 'America/Los_Angeles'),
  ('ca-sanger', 'Sanger', 'CA', 'America/Los_Angeles'),
  ('ca-santa-barbara', 'Santa Barbara', 'CA', 'America/Los_Angeles'),
  ('ca-santa-clara', 'Santa Clara', 'CA', 'America/Los_Angeles'),
  ('ca-santa-clarita', 'Santa Clarita', 'CA', 'America/Los_Angeles'),
  ('ca-santa-cruz', 'Santa Cruz', 'CA', 'America/Los_Angeles'),
  ('ca-santa-margarita', 'Santa Margarita', 'CA', 'America/Los_Angeles'),
  ('ca-santa-maria', 'Santa Maria', 'CA', 'America/Los_Angeles'),
  ('ca-santa-monica', 'Santa Monica', 'CA', 'America/Los_Angeles'),
  ('ca-santa-rosa', 'Santa Rosa', 'CA', 'America/Los_Angeles'),
  ('ca-santee', 'Santee', 'CA', 'America/Los_Angeles'),
  ('ca-saratoga', 'Saratoga', 'CA', 'America/Los_Angeles'),
  ('ca-sausalito', 'Sausalito', 'CA', 'America/Los_Angeles'),
  ('ca-shasta-lake', 'Shasta Lake', 'CA', 'America/Los_Angeles'),
  ('ca-sonoma', 'Sonoma', 'CA', 'America/Los_Angeles'),
  ('ca-south-el-monte', 'South El Monte', 'CA', 'America/Los_Angeles'),
  ('ca-south-pasadena', 'South Pasadena', 'CA', 'America/Los_Angeles'),
  ('ca-stinson-beach', 'Stinson Beach', 'CA', 'America/Los_Angeles'),
  ('ca-stockton', 'Stockton', 'CA', 'America/Los_Angeles'),
  ('ca-susanville', 'Susanville', 'CA', 'America/Los_Angeles'),
  ('ca-sylmar', 'Sylmar', 'CA', 'America/Los_Angeles'),
  ('ca-temecula', 'Temecula', 'CA', 'America/Los_Angeles'),
  ('ca-temple-city', 'Temple City', 'CA', 'America/Los_Angeles'),
  ('ca-templeton', 'Templeton', 'CA', 'America/Los_Angeles'),
  ('ca-tiburon', 'Tiburon', 'CA', 'America/Los_Angeles'),
  ('ca-tuolumne', 'Tuolumne', 'CA', 'America/Los_Angeles'),
  ('ca-turlock', 'Turlock', 'CA', 'America/Los_Angeles'),
  ('ca-twentynine-palms', 'Twentynine Palms', 'CA', 'America/Los_Angeles'),
  ('ca-ukiah', 'Ukiah', 'CA', 'America/Los_Angeles'),
  ('ca-union-city', 'Union City', 'CA', 'America/Los_Angeles'),
  ('ca-upland', 'Upland', 'CA', 'America/Los_Angeles'),
  ('ca-valencia', 'Valencia', 'CA', 'America/Los_Angeles'),
  ('ca-van-nuys', 'Van Nuys', 'CA', 'America/Los_Angeles'),
  ('ca-venice', 'Venice', 'CA', 'America/Los_Angeles'),
  ('ca-ventura', 'Ventura', 'CA', 'America/Los_Angeles'),
  ('ca-villa-park', 'Villa Park', 'CA', 'America/Los_Angeles'),
  ('ca-visalia', 'Visalia', 'CA', 'America/Los_Angeles'),
  ('ca-walnut', 'Walnut', 'CA', 'America/Los_Angeles'),
  ('ca-walnut-creek', 'Walnut Creek', 'CA', 'America/Los_Angeles'),
  ('ca-watsonville', 'Watsonville', 'CA', 'America/Los_Angeles'),
  ('ca-west-sacramento', 'West Sacramento', 'CA', 'America/Los_Angeles'),
  ('ca-westlake-village', 'Westlake Village', 'CA', 'America/Los_Angeles'),
  ('ca-winters', 'Winters', 'CA', 'America/Los_Angeles'),
  ('ca-woodlake', 'Woodlake', 'CA', 'America/Los_Angeles'),
  ('ca-woodside', 'Woodside', 'CA', 'America/Los_Angeles'),
  ('ca-yorba-linda', 'Yorba Linda', 'CA', 'America/Los_Angeles')
ON CONFLICT (id) DO NOTHING;

-- 3. User-added races on event_instances ------------------------------------------------------

-- The constant default backfills every existing row to 'approved' without a table rewrite.
ALTER TABLE public.event_instances
  ADD COLUMN approval_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN place_id text,
  ADD COLUMN approved_at timestamptz;

ALTER TABLE public.event_instances
  ADD CONSTRAINT event_instances_approval_status_check
    CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  ADD CONSTRAINT event_instances_pending_needs_place
    CHECK (approval_status <> 'pending' OR place_id IS NOT NULL),
  ADD CONSTRAINT event_instances_place_id_fkey
    FOREIGN KEY (place_id) REFERENCES public.race_places (id) ON DELETE RESTRICT;

-- Duplicate detection and the FK: user races by place and day.
CREATE INDEX event_instances_place_date_idx ON public.event_instances (place_id, date)
  WHERE place_id IS NOT NULL;
-- The owner's review queue.
CREATE INDEX event_instances_pending_idx ON public.event_instances (created_at)
  WHERE approval_status = 'pending';

-- Approved user races are visible to every signed-in user. Rows without a place_id (all rows
-- that existed before this migration and every legacy custom or official-linked instance) are
-- not matched, so their visibility is unchanged.
CREATE POLICY event_instances_select_approved_user_race ON public.event_instances
  FOR SELECT TO authenticated
  USING (place_id IS NOT NULL AND approval_status = 'approved'
         AND duplicate_of_event_instance_id IS NULL);

-- Restrictive: an approved user race is shared, so its creator can no longer delete it. Rows
-- without a place_id are not affected.
CREATE POLICY event_instances_delete_not_approved_user_race ON public.event_instances
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (place_id IS NULL OR approval_status <> 'approved');

CREATE FUNCTION private.saker_event_instance_user_race_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $function$
BEGIN
  -- The owner (SQL editor), service role and jobs carry no authenticated JWT role. Account
  -- deletion (service_role only today) may reassign a shared race's creator; its flag is
  -- honoured too in case a future caller runs it with a user JWT.
  IF COALESCE(auth.role(), '') <> 'authenticated'
     OR COALESCE(current_setting('app.account_deletion', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.approval_status := CASE WHEN NEW.place_id IS NULL THEN 'approved' ELSE 'pending' END;
    NEW.approved_at := NULL;
    RETURN NEW;
  END IF;

  IF NEW.approval_status IS DISTINCT FROM OLD.approval_status
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.place_id IS DISTINCT FROM OLD.place_id THEN
    RAISE EXCEPTION 'Race approval and place are set by Saker.' USING ERRCODE = '42501';
  END IF;

  IF OLD.place_id IS NOT NULL AND OLD.approval_status = 'approved'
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

CREATE TRIGGER event_instances_user_race_guard
  BEFORE INSERT OR UPDATE ON public.event_instances
  FOR EACH ROW EXECUTE FUNCTION private.saker_event_instance_user_race_guard();

-- Rate limit action 'race_add': 10 create_user_race calls per user per day (duplicate probes
-- included). The owner tunes it with an UPDATE on private.social_rate_limits.
ALTER TABLE private.social_rate_limits DROP CONSTRAINT IF EXISTS social_rate_limits_action_check;
ALTER TABLE private.social_rate_limits ADD CONSTRAINT social_rate_limits_action_check
  CHECK (action IN ('comment', 'follow', 'like', 'post', 'race_add'));
ALTER TABLE private.social_rate_events DROP CONSTRAINT IF EXISTS social_rate_events_action_check;
ALTER TABLE private.social_rate_events ADD CONSTRAINT social_rate_events_action_check
  CHECK (action IN ('comment', 'follow', 'like', 'post', 'follow_notification',
                    'food_cache_update', 'race_add'));
INSERT INTO private.social_rate_limits (action, window_length, max_events)
VALUES ('race_add', interval '1 day', 10)
ON CONFLICT (action, window_length) DO NOTHING;

CREATE FUNCTION public.create_user_race(
  p_name text,
  p_date date,
  p_place_id text,
  p_distance_m numeric,
  p_sport_key text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_name text;
  v_norm text;
  v_place public.race_places%ROWTYPE;
  v_distance integer;
  v_match public.event_instances%ROWTYPE;
  v_race_id text;
  v_other uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR COALESCE(current_setting('role', true), '') <> 'authenticated' THEN
    RAISE EXCEPTION 'Sign in to add a race.' USING ERRCODE = '42501';
  END IF;

  v_name := regexp_replace(btrim(COALESCE(p_name, '')), '\s+', ' ', 'g');
  IF char_length(v_name) NOT BETWEEN 3 AND 120 THEN
    RAISE EXCEPTION 'Race name must be 3 to 120 characters.' USING ERRCODE = '22023';
  END IF;
  v_norm := private.saker_race_name_normalize(v_name);
  IF char_length(v_norm) < 3 THEN
    RAISE EXCEPTION 'Race name must contain letters or numbers.' USING ERRCODE = '22023';
  END IF;
  IF p_date IS NULL OR p_date < DATE '2000-01-01' OR p_date > CURRENT_DATE + 730 THEN
    RAISE EXCEPTION 'Race date must be between 2000 and two years from today.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_place FROM public.race_places pl WHERE pl.id = p_place_id AND pl.is_active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pick the town from the list.' USING ERRCODE = '22023';
  END IF;
  IF p_distance_m IS NULL OR p_distance_m < 100 OR p_distance_m > 999999 THEN
    RAISE EXCEPTION 'Distance must be 100 m to 999 km.' USING ERRCODE = '22023';
  END IF;
  v_distance := round(p_distance_m)::integer;
  IF p_sport_key IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.sport_types st WHERE st.key = p_sport_key AND st.is_active) THEN
    RAISE EXCEPTION 'Unknown sport.' USING ERRCODE = '22023';
  END IF;

  -- 10 per day, duplicate probes included (PT429, rolls back with the call).
  PERFORM private.saker_take_social_rate_token(v_uid, 'race_add');

  -- An approved user race, or the caller's own pending one, at this place and date.
  SELECT ei.* INTO v_match
    FROM public.event_instances ei
   WHERE ei.place_id = v_place.id
     AND ei.date = p_date
     AND ei.duplicate_of_event_instance_id IS NULL
     AND (ei.approval_status = 'approved'
          OR (ei.approval_status = 'pending' AND ei.created_by_user_id = v_uid))
     AND public.similarity(private.saker_race_name_normalize(ei.name), v_norm) > 0.5
   ORDER BY public.similarity(private.saker_race_name_normalize(ei.name), v_norm) DESC,
            (ei.approval_status = 'approved') DESC, ei.created_at, ei.id
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'result', 'duplicate',
      'match', 'event_instance',
      'event_instance_id', v_match.id,
      'approval_status', v_match.approval_status,
      'name', v_match.name,
      'date', to_char(v_match.date, 'YYYY-MM-DD'));
  END IF;

  -- A published catalog race in the same town on that day.
  SELECT r.id INTO v_race_id
    FROM public.race_catalog r
   WHERE r.is_published
     AND r.state = v_place.state
     AND lower(r.city) = lower(v_place.city)
     AND (r.date = p_date OR EXISTS (
           SELECT 1 FROM public.race_catalog_distances d WHERE d.race_id = r.id AND d.date = p_date))
     AND public.similarity(r.name_search, v_norm) > 0.5
   ORDER BY public.similarity(r.name_search, v_norm) DESC, r.id
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'result', 'duplicate',
      'match', 'race_catalog',
      'race_id', v_race_id,
      'race', private.saker_race_catalog_json(v_race_id));
  END IF;

  -- Surface the existing 3-per-hour event_instances limit as PT429 instead of a plain error.
  IF (SELECT count(*) FROM public.event_instances ei
       WHERE ei.created_by_user_id = v_uid AND ei.created_at > now() - interval '1 hour') >= 3 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'PT429',
      MESSAGE = 'Too many requests. Try again shortly.',
      DETAIL = 'saker_social_rate_limit:race_add';
  END IF;

  -- Another user's pending entry for the same race: link it for the owner's review. Nothing
  -- about it is returned.
  SELECT ei.id INTO v_other
    FROM public.event_instances ei
   WHERE ei.place_id = v_place.id
     AND ei.date = p_date
     AND ei.approval_status = 'pending'
     AND ei.duplicate_of_event_instance_id IS NULL
     AND ei.created_by_user_id <> v_uid
     AND public.similarity(private.saker_race_name_normalize(ei.name), v_norm) > 0.5
   ORDER BY ei.created_at, ei.id
   LIMIT 1;

  -- created_by_user_id comes from its auth.uid() default (and event_instance_rate_limit);
  -- approval_status is forced to 'pending' by the guard trigger.
  INSERT INTO public.event_instances (
    name, date, sport_key, location_string, canonical_distance_meters, place_id,
    timezone_name, duplicate_of_event_instance_id)
  VALUES (
    v_name, p_date, p_sport_key, v_place.city || ', ' || v_place.state, v_distance, v_place.id,
    v_place.timezone, v_other)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'result', 'created',
    'event_instance_id', v_id,
    'approval_status', 'pending',
    'medal_key', 'uei-' || v_id::text || '-' || v_distance::text);
END;
$function$;

-- Function ACLs -------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION private.saker_race_name_normalize(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_race_catalog_touch() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_race_catalog_json(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.saker_event_instance_user_race_guard() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.search_race_catalog(text, text, date, date, integer)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_user_race(text, date, text, numeric, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_race_catalog(text, text, date, date, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_user_race(text, date, text, numeric, text) TO authenticated;

-- Comments ------------------------------------------------------------------------------------

COMMENT ON TABLE public.race_catalog IS
  'Event Passport historical race catalog (AZ + CA, 2022..2027), one row per race-year. Written only by the owner''s service-key import (scripts/collectibles/upsert_catalog.mjs); authenticated reads published rows. Re-importable: excluded from the R2 data backup.';
COMMENT ON COLUMN public.race_catalog.id IS
  'Opaque race-year id owned by the importer: rsu-<race_id> (bundled year), rsu-<race_id>-y<yyyy> (other years), cur-<curated id>.';
COMMENT ON COLUMN public.race_catalog.source_race_id IS 'The listing source''s race id (RunSignup race_id, or the curated slug).';
COMMENT ON COLUMN public.race_catalog.name_search IS 'Generated: lower-case, accent-folded, a-z0-9 words of name; trigram indexed.';
COMMENT ON COLUMN public.race_catalog.date IS 'Local date of the earliest distance.';
COMMENT ON COLUMN public.race_catalog.theme IS 'Structural art theme of the earliest distance (never the event name).';
COMMENT ON COLUMN public.race_catalog.is_published IS 'Unpublished rows are invisible to app users and search.';
COMMENT ON TABLE public.race_catalog_distances IS
  'One row per distance of a race_catalog race-year. id is the medal key (rsu-<race_id>-<event_id> or the curated distance id), stored in passport entries as metadata.collectible.catalog_event_id.';
COMMENT ON COLUMN public.race_catalog_distances.tier IS
  'Descriptive distance class (short, half, marathon, ultra, ride, tri), kept because passport entry metadata (collectible.tier) and CollectibleSpec.tier already carry it. The medal worker may use it only for sport cues (bike or tri imagery). It never selects rim metal, size, grandeur or the placeholder look.';
COMMENT ON COLUMN public.race_catalog_distances.start_local IS 'Local wall-clock start HH:MM in the race timezone.';
COMMENT ON COLUMN public.race_catalog_distances.distance_m IS 'Distance in metres, NULL when the listing gave none.';
COMMENT ON TABLE public.race_places IS
  'Known towns for user-added races ("Can''t find it?"), seeded from the bundled catalogs. Read-only for authenticated; event_instances.place_id references it.';
COMMENT ON COLUMN public.event_instances.approval_status IS
  'pending | approved | rejected. Rows that existed before 20261123100000 were backfilled to approved and keep their previous visibility. User-added races (place_id set) start pending, are visible only to their creator until the owner approves them with SQL, and only approved ones enter the medal queue.';
COMMENT ON COLUMN public.event_instances.place_id IS
  'Known town of a user-added race (public.race_places). NULL for legacy custom and official-linked instances.';
COMMENT ON COLUMN public.event_instances.approved_at IS 'When the owner approved the user-added race.';
COMMENT ON FUNCTION public.search_race_catalog(text, text, date, date, integer) IS
  'Event Passport: search published race_catalog rows (query <= 200 chars, limit clamped 1..50, optional state and date range). Returns a JSON array of races in the bundled catalog race shape. authenticated only.';
COMMENT ON FUNCTION public.create_user_race(text, date, text, numeric, text) IS
  'Event Passport "Can''t find it?": validates, detects duplicates (same date and place, similarity > 0.5 against approved user races, the caller''s pending races and race_catalog), else inserts a pending event_instances row. Returns {result: created|duplicate, ...}. 10 calls/day (PT429).';
COMMENT ON FUNCTION private.saker_race_name_normalize(text) IS
  'Race name normalisation: lower case, Latin accents folded, a-z0-9 words. Same expression as race_catalog.name_search.';
COMMENT ON FUNCTION private.saker_race_catalog_json(text) IS
  'One race_catalog race with its distances in the bundled catalog JSON shape (CatalogRace.fromJson).';
COMMENT ON FUNCTION private.saker_race_catalog_touch() IS 'Sets updated_at on race_catalog and race_catalog_distances updates.';
COMMENT ON FUNCTION private.saker_event_instance_user_race_guard() IS
  'Client inserts with a place_id are pending; clients cannot change approval_status, approved_at or place_id, or edit an approved user race.';

NOTIFY pgrst, 'reload schema';
COMMIT;
