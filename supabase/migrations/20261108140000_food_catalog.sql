-- Forward only: NUT-03b verified food catalog (owner migration window 2).
-- docs/nutrition/NUT-03_VERIFIED_FOOD_CATALOG.md section 3b.
--
-- Four reference tables for the USDA FoodData Central generic sets (Foundation, SR Legacy,
-- FNDDS; CC0 1.0) and a cache of USDA Branded lookups made by the Saker API:
--   public.food_catalog                one row per food, nutrients per 100 g in Saker keys
--   public.food_catalog_portions       household portions with gram weights
--   public.nutrient_codes              Saker nutrient keys, units, FDC ids, adult DRIs
--   public.food_catalog_branded_cache  normalized FDC Branded results per GTIN (LRU, 10,000 rows)
-- The tables start empty. The owner loads them with scripts/catalog/load_catalog.sql from the
-- output of scripts/catalog/import_fdc.mjs (docs/release/FOOD_CATALOG_RUNBOOK.md).
--
-- ODbL isolation: nothing here reads or writes public.food_cache (Open Food Facts derived,
-- ODbL). No function or trigger joins the two; scripts/release/supabase_food_catalog_matrix.sql
-- proves it.
--
-- Access:
--   * RLS is enabled on all four tables. No client role may insert, update or delete.
--   * authenticated may SELECT food_catalog, food_catalog_portions and nutrient_codes (public
--     reference data; policies are SELECT-only USING (true)). anon gets nothing.
--   * food_catalog_branded_cache has no client grant at all.
--   * The Saker API reads through its restricted saker_semantic role. That role has no USAGE
--     on schema public by design (connect-store.ts restrictedSemanticRoleQuery refuses to
--     start otherwise), so it gets no table grants. Instead it may EXECUTE four SECURITY
--     DEFINER functions in schema saker_semantic: food_catalog_search, food_catalog_get,
--     food_catalog_branded_get and food_catalog_branded_put. The last is the only write path
--     and it can touch only the branded cache. This replaces the design's direct grants to
--     saker_semantic with a narrower, equivalent surface.
--   * Each of the four also validates its caller, independently of the grants: the effective
--     caller (the SET ROLE value when one is active, as PostgREST sets for anon and
--     authenticated, else the login role) must be saker_semantic, or it raises 42501.
--
-- pg_trgm is already installed in schema public by the production baseline; the trigram index
-- and word_similarity use it from there.
BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

CREATE TABLE public.food_catalog (
  catalog_id         text PRIMARY KEY
                     CHECK (catalog_id ~ '^(fdc|cnf|cofid|ausnut):[0-9A-Za-z_-]{1,40}$'),
  fdc_id             integer UNIQUE CHECK (fdc_id IS NULL OR fdc_id > 0),
  data_type          text NOT NULL CHECK (data_type IN
                       ('foundation', 'sr_legacy', 'survey_fndds', 'cnf', 'cofid', 'ausnut')),
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 300),
  category           text CHECK (category IS NULL OR char_length(category) <= 200),
  aliases            text[] NOT NULL DEFAULT '{}' CHECK (cardinality(aliases) <= 16),
  search_text        text NOT NULL CHECK (char_length(search_text) BETWEEN 1 AND 1000),
  nutrients          jsonb NOT NULL CHECK (jsonb_typeof(nutrients) = 'object'),
  default_portion_id bigint,
  density_g_per_ml   double precision CHECK (density_g_per_ml IS NULL
                       OR density_g_per_ml BETWEEN 0.2 AND 3.0),
  source_version     text NOT NULL CHECK (char_length(source_version) BETWEEN 1 AND 100),
  license            text NOT NULL DEFAULT 'CC0-1.0'
                     CHECK (license IN ('CC0-1.0', 'OGL-UK-3.0', 'OGL-CA-2.0', 'CC-BY-4.0')),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT food_catalog_fdc_identity CHECK (
    (data_type IN ('foundation', 'sr_legacy', 'survey_fndds'))
      = (fdc_id IS NOT NULL AND catalog_id = 'fdc:' || fdc_id::text)
  )
);

CREATE TABLE public.food_catalog_portions (
  portion_id  bigint PRIMARY KEY,
  catalog_id  text NOT NULL REFERENCES public.food_catalog(catalog_id) ON DELETE CASCADE,
  seq         integer NOT NULL DEFAULT 0,
  amount      double precision NOT NULL CHECK (amount > 0),
  unit        text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 20),
  modifier    text CHECK (modifier IS NULL OR char_length(modifier) <= 200),
  description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 200),
  gram_weight double precision NOT NULL CHECK (gram_weight > 0 AND gram_weight <= 5000)
);
CREATE INDEX food_catalog_portions_catalog_idx ON public.food_catalog_portions (catalog_id, seq);

ALTER TABLE public.food_catalog
  ADD CONSTRAINT food_catalog_default_portion_fk
  FOREIGN KEY (default_portion_id) REFERENCES public.food_catalog_portions(portion_id)
  DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX food_catalog_default_portion_idx ON public.food_catalog (default_portion_id)
  WHERE default_portion_id IS NOT NULL;

CREATE TABLE public.nutrient_codes (
  key              text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  label            text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  unit             text NOT NULL CHECK (unit IN ('kcal', 'g', 'mg', 'ug')),
  storage_unit     text NOT NULL CHECK (storage_unit IN ('kcal', 'g')),
  fdc_nutrient_ids integer[] NOT NULL DEFAULT '{}',
  rda              jsonb CHECK (rda IS NULL OR jsonb_typeof(rda) = 'object')
);

CREATE TABLE public.food_catalog_branded_cache (
  gtin_upc    text PRIMARY KEY CHECK (gtin_upc ~ '^[0-9]{8,14}$'),
  fdc_id      integer NOT NULL CHECK (fdc_id > 0),
  payload     jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'
                AND octet_length(payload::text) <= 16384),
  license     text NOT NULL DEFAULT 'CC0-1.0' CHECK (license = 'CC0-1.0'),
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  last_hit_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX food_catalog_branded_cache_lru_idx
  ON public.food_catalog_branded_cache (last_hit_at DESC, gtin_upc);

CREATE INDEX food_catalog_search_trgm ON public.food_catalog
  USING gin (search_text public.gin_trgm_ops);
CREATE INDEX food_catalog_data_type_idx ON public.food_catalog (data_type);

-- Access ----------------------------------------------------------------------------------

ALTER TABLE public.food_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_catalog_portions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nutrient_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.food_catalog_branded_cache ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.food_catalog, public.food_catalog_portions, public.nutrient_codes,
  public.food_catalog_branded_cache
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
GRANT SELECT ON TABLE public.food_catalog, public.food_catalog_portions, public.nutrient_codes
  TO authenticated;

CREATE POLICY food_catalog_read ON public.food_catalog
  FOR SELECT TO authenticated USING (true);
CREATE POLICY food_catalog_portions_read ON public.food_catalog_portions
  FOR SELECT TO authenticated USING (true);
CREATE POLICY nutrient_codes_read ON public.nutrient_codes
  FOR SELECT TO authenticated USING (true);
-- food_catalog_branded_cache: no policy, so RLS denies every client role.

-- Helpers (private; reached only from the SECURITY DEFINER functions below) ---------------

-- Same normalisation as scripts/catalog/import_fdc.mjs normalizeText: lower case, Latin
-- accents folded (the characters NFKD decomposes), anything but a-z0-9 becomes one space.
CREATE FUNCTION private.saker_food_catalog_normalize(p_value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $function$
  SELECT btrim(regexp_replace(
    translate(lower(p_value),
      'àáâãäåāăąçćčèéêëēėęěìíîïīįñńňòóôõöōőùúûüūůűųýÿžźż',
      'aaaaaaaaaccceeeeeeeeiiiiiinnnooooooouuuuuuuuyyzzz'),
    '[^a-z0-9]+', ' ', 'g'));
$function$;

CREATE FUNCTION private.saker_food_catalog_item(p_catalog_id text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $function$
  SELECT jsonb_build_object(
    'catalog_id', c.catalog_id,
    'fdc_id', c.fdc_id,
    'name', c.name,
    'data_type', c.data_type,
    'category', c.category,
    'aliases', to_jsonb(c.aliases),
    'verified', true,
    'license', c.license,
    'source_version', c.source_version,
    'nutrients_per_100g', c.nutrients,
    'density_g_per_ml', c.density_g_per_ml,
    'portions', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'portion_id', p.portion_id,
               'seq', p.seq,
               'amount', p.amount,
               'unit', p.unit,
               'modifier', p.modifier,
               'description', p.description,
               'gram_weight', p.gram_weight)
             ORDER BY p.seq, p.portion_id)
        FROM public.food_catalog_portions p
       WHERE p.catalog_id = c.catalog_id), '[]'::jsonb),
    'default_portion_id', c.default_portion_id)
  FROM public.food_catalog c
  WHERE c.catalog_id = p_catalog_id;
$function$;

-- Explicit caller validation for the SECURITY DEFINER API functions below (AGENTS.md), so a
-- widened EXECUTE grant alone would still not let a client role in. Inside a definer function
-- current_user is the owner, but the role GUC keeps the invoker's SET ROLE.
CREATE FUNCTION private.saker_food_catalog_require_api_role()
RETURNS void LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
DECLARE
  v_role text := current_setting('role', true);
  v_caller text := CASE WHEN v_role IS NULL OR v_role IN ('', 'none')
                        THEN session_user::text ELSE v_role END;
BEGIN
  IF v_caller IS DISTINCT FROM 'saker_semantic' THEN
    RAISE EXCEPTION 'Food catalog API functions are reserved for the Saker API role.'
      USING ERRCODE = '42501';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.saker_food_catalog_require_api_role()
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.saker_food_catalog_normalize(text)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;
REVOKE ALL ON FUNCTION private.saker_food_catalog_item(text)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- Saker API surface (role saker_semantic only) --------------------------------------------

-- Search: a food matches when any query word (a trailing plural "s" trimmed) is a substring
-- of search_text, or when the whole query passes pg_trgm's default word-similarity threshold.
-- Ranked by words matched, then name prefix, then word similarity, then shorter name.
CREATE FUNCTION saker_semantic.food_catalog_search(
  p_query text,
  p_limit integer DEFAULT 10,
  p_types text[] DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_query text;
  v_patterns text[];
  v_result jsonb;
BEGIN
  PERFORM private.saker_food_catalog_require_api_role();
  IF p_query IS NULL OR char_length(p_query) > 200 THEN
    RAISE EXCEPTION 'Food catalog query must be 2 to 200 characters.' USING ERRCODE = '22023';
  END IF;
  v_query := private.saker_food_catalog_normalize(p_query);
  IF char_length(v_query) < 2 THEN
    RAISE EXCEPTION 'Food catalog query must be 2 to 200 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 25 THEN
    RAISE EXCEPTION 'Food catalog limit must be 1 to 25.' USING ERRCODE = '22023';
  END IF;
  IF p_types IS NOT NULL AND (cardinality(p_types) = 0 OR array_position(p_types, NULL) IS NOT NULL
      OR NOT p_types <@ ARRAY['foundation', 'sr_legacy', 'survey_fndds', 'cnf', 'cofid', 'ausnut']) THEN
    RAISE EXCEPTION 'Unsupported food catalog data type.' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(DISTINCT '%' || CASE WHEN char_length(word) >= 4 AND word LIKE '%s'
                                        THEN left(word, -1) ELSE word END || '%')
    INTO v_patterns
    FROM (SELECT word FROM unnest(string_to_array(v_query, ' ')) AS word LIMIT 8) words;

  SELECT COALESCE(jsonb_agg(private.saker_food_catalog_item(m.catalog_id) ORDER BY m.ord), '[]'::jsonb)
    INTO v_result
    FROM (
      SELECT c.catalog_id,
             row_number() OVER (ORDER BY
               (SELECT count(*) FROM unnest(v_patterns) AS pattern WHERE c.search_text LIKE pattern) DESC,
               (c.search_text LIKE v_query || '%') DESC,
               public.word_similarity(v_query, c.search_text) DESC,
               char_length(c.name),
               c.catalog_id) AS ord
        FROM public.food_catalog c
       WHERE (p_types IS NULL OR c.data_type = ANY (p_types))
         AND (c.search_text LIKE ANY (v_patterns)
              OR v_query OPERATOR(public.<%) c.search_text)
       ORDER BY ord
       LIMIT p_limit
    ) m;
  RETURN v_result;
END;
$function$;

CREATE FUNCTION saker_semantic.food_catalog_get(p_catalog_id text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  PERFORM private.saker_food_catalog_require_api_role();
  IF p_catalog_id IS NULL OR p_catalog_id !~ '^(fdc|cnf|cofid|ausnut):[0-9A-Za-z_-]{1,40}$' THEN
    RAISE EXCEPTION 'Invalid food catalog id.' USING ERRCODE = '22023';
  END IF;
  RETURN private.saker_food_catalog_item(p_catalog_id); -- NULL when absent
END;
$function$;

CREATE FUNCTION saker_semantic.food_catalog_branded_get(p_gtin text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM private.saker_food_catalog_require_api_role();
  IF p_gtin IS NULL OR p_gtin !~ '^[0-9]{8,14}$' THEN
    RAISE EXCEPTION 'Invalid GTIN.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.food_catalog_branded_cache b
     SET last_hit_at = now()
   WHERE b.gtin_upc = p_gtin
  RETURNING jsonb_build_object('gtin_upc', b.gtin_upc, 'fdc_id', b.fdc_id, 'payload', b.payload,
                               'license', b.license, 'fetched_at', b.fetched_at)
    INTO v_result;
  RETURN v_result; -- NULL on a miss
END;
$function$;

CREATE FUNCTION saker_semantic.food_catalog_branded_put(p_gtin text, p_fdc_id integer, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM private.saker_food_catalog_require_api_role();
  IF p_gtin IS NULL OR p_gtin !~ '^[0-9]{8,14}$' THEN
    RAISE EXCEPTION 'Invalid GTIN.' USING ERRCODE = '22023';
  END IF;
  IF p_fdc_id IS NULL OR p_fdc_id <= 0 THEN
    RAISE EXCEPTION 'Invalid FDC id.' USING ERRCODE = '22023';
  END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR octet_length(p_payload::text) > 16384 THEN
    RAISE EXCEPTION 'Branded cache payload must be an object of at most 16 KB.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.food_catalog_branded_cache AS b (gtin_upc, fdc_id, payload)
  VALUES (p_gtin, p_fdc_id, p_payload)
  ON CONFLICT (gtin_upc) DO UPDATE
     SET fdc_id = EXCLUDED.fdc_id, payload = EXCLUDED.payload, fetched_at = now(), last_hit_at = now()
  RETURNING jsonb_build_object('gtin_upc', b.gtin_upc, 'fdc_id', b.fdc_id, 'payload', b.payload,
                               'license', b.license, 'fetched_at', b.fetched_at)
    INTO v_result;
  -- Keep the 10,000 most recently used rows (sizing table: at most 15 MB).
  DELETE FROM public.food_catalog_branded_cache old
   WHERE old.gtin_upc IN (
     SELECT k.gtin_upc FROM public.food_catalog_branded_cache k
      ORDER BY k.last_hit_at DESC, k.gtin_upc
     OFFSET 10000);
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION saker_semantic.food_catalog_search(text, integer, text[])
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.food_catalog_get(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.food_catalog_branded_get(text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION saker_semantic.food_catalog_branded_put(text, integer, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION saker_semantic.food_catalog_search(text, integer, text[]) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.food_catalog_get(text) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.food_catalog_branded_get(text) TO saker_semantic;
GRANT EXECUTE ON FUNCTION saker_semantic.food_catalog_branded_put(text, integer, jsonb) TO saker_semantic;

-- Comments --------------------------------------------------------------------------------

COMMENT ON TABLE public.food_catalog IS
  'NUT-03b: verified generic foods (USDA FDC Foundation, SR Legacy, FNDDS; CC0). Loaded only by the owner from scripts/catalog/import_fdc.mjs output. Never written from, or into, food_cache (ODbL).';
COMMENT ON COLUMN public.food_catalog.catalog_id IS 'Source-prefixed id: fdc:<fdcId> (3d adds cnf:, cofid:, ausnut:).';
COMMENT ON COLUMN public.food_catalog.aliases IS 'Normalised search aliases (FNDDS survey names without qualifiers).';
COMMENT ON COLUMN public.food_catalog.search_text IS 'Importer-computed normalised name + aliases; trigram indexed.';
COMMENT ON COLUMN public.food_catalog.nutrients IS 'Per 100 g, Saker nutrient keys (calories in kcal, others in grams). Missing nutrients are omitted, not 0.';
COMMENT ON COLUMN public.food_catalog.density_g_per_ml IS 'Median g/ml from paired FDC volume portions, 0.2-3.0, else NULL.';
COMMENT ON COLUMN public.food_catalog.source_version IS 'Dataset and release, e.g. ''FDC SR Legacy 2018-04''.';
COMMENT ON TABLE public.food_catalog_portions IS
  'NUT-03b: household portions of food_catalog rows. unit is normalised (g, ml, cup, tbsp, tsp, fl_oz, oz, lb, slice, piece, serving).';
COMMENT ON TABLE public.nutrient_codes IS
  'NUT-03b: Saker nutrient keys with display unit, storage unit, FDC nutrient ids in priority order, and adult DRIs (rda: adult_female, adult_male, ul) in storage units.';
COMMENT ON TABLE public.food_catalog_branded_cache IS
  'NUT-03b: normalized USDA FDC Branded lookups by GTIN, written only by the Saker API through saker_semantic.food_catalog_branded_put. LRU-capped at 10,000 rows. No client access.';
COMMENT ON FUNCTION saker_semantic.food_catalog_search(text, integer, text[]) IS
  'NUT-03b Saker API: catalog search (limit 1-25, optional data_type filter); returns a JSON array of catalog items.';
COMMENT ON FUNCTION saker_semantic.food_catalog_get(text) IS
  'NUT-03b Saker API: one catalog item with portions, or NULL.';
COMMENT ON FUNCTION saker_semantic.food_catalog_branded_get(text) IS
  'NUT-03b Saker API: branded cache read by GTIN; refreshes last_hit_at; NULL on a miss.';
COMMENT ON FUNCTION saker_semantic.food_catalog_branded_put(text, integer, jsonb) IS
  'NUT-03b Saker API: upserts one normalized FDC Branded result and evicts beyond 10,000 rows (least recently used).';
COMMENT ON FUNCTION private.saker_food_catalog_normalize(text) IS
  'NUT-03b: query/search_text normalisation shared with scripts/catalog/import_fdc.mjs.';
COMMENT ON FUNCTION private.saker_food_catalog_require_api_role() IS
  'NUT-03b: raises 42501 unless the effective caller (SET ROLE, else login role) is saker_semantic.';
COMMENT ON FUNCTION private.saker_food_catalog_item(text) IS
  'NUT-03b: the catalog item JSON shape returned by the Saker API.';

NOTIFY pgrst, 'reload schema';
COMMIT;
