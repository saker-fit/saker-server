-- Misspelling-tolerant search for Saker's restaurant items (rows keyed
-- 'rest:<chain>:<item>' in public.food_cache, loaded by
-- 20261216100000_restaurant_foods).
--
-- The app's own food_cache search is a plain substring match on the name,
-- so "chicfila" or "chic-fil-a" never finds "Chick-fil-A". The
-- off-text-search edge function, which every app build already calls, now
-- also calls search_restaurant_foods and puts its matches first. That needs
-- no new app build.
--
-- 1. public.search_restaurant_foods(query): pg_trgm word_similarity between
--    the query and each restaurant name, both as typed and with case,
--    spaces and punctuation removed, so small spelling slips still match.
-- 2. upsert_food_cache skips 'rest:' keys. The app writes every search
--    result with a code back to food_cache; for these rows that write could
--    only hit the verified-row write guard and fail the whole batch. Users
--    also cannot claim the restaurant namespace for their own rows.

-- 1. Search ----------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.saker_compact_food_text(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_temp
AS $$
  SELECT regexp_replace(lower(public.unaccent(coalesce(p_text, ''))), '[^a-z0-9]', '', 'g')
$$;

REVOKE ALL ON FUNCTION public.saker_compact_food_text(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.saker_compact_food_text(text) TO authenticated;

CREATE INDEX IF NOT EXISTS food_cache_restaurant_key_idx
  ON public.food_cache (barcode)
  WHERE barcode LIKE 'rest:%';

CREATE OR REPLACE FUNCTION public.search_restaurant_foods(p_query text)
RETURNS TABLE (
  barcode text,
  name text,
  brand text,
  calories_100g double precision,
  protein_100g double precision,
  carbs_100g double precision,
  fat_100g double precision,
  fiber_100g double precision,
  sugar_100g double precision,
  sodium_100g double precision,
  serving_size_g double precision,
  serving_description text,
  serving_nutrition jsonb,
  score real
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH q AS (
    SELECT public.saker_compact_food_text(left(p_query, 100)) AS c,
           lower(public.unaccent(left(coalesce(p_query, ''), 100))) AS w
  ),
  scored AS (
    SELECT f.*,
           -- Compacted text forgives "chicfila" vs "Chick-fil-A"; the plain
           -- words keep whole-word matches ("nuggets") at the top.
           greatest(
             public.word_similarity(q.c, public.saker_compact_food_text(f.name)),
             public.word_similarity(q.w, lower(public.unaccent(f.name)))
           ) AS s
    FROM public.food_cache f, q
    WHERE f.barcode LIKE 'rest:%'
      AND NOT coalesce(f.is_quarantined, false)
      AND length(q.c) >= 3
  )
  SELECT barcode, name, brand,
         calories_100g::double precision, protein_100g::double precision,
         carbs_100g::double precision, fat_100g::double precision,
         fiber_100g::double precision, sugar_100g::double precision,
         sodium_100g::double precision, serving_size_g::double precision,
         serving_description, serving_nutrition, s
  FROM scored
  WHERE s >= 0.45
  ORDER BY s DESC, length(name), name
  LIMIT 20
$$;

REVOKE ALL ON FUNCTION public.search_restaurant_foods(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_restaurant_foods(text) TO authenticated;

-- 2. Keep client cache writes out of the restaurant namespace ---------------

DO $patch$
DECLARE
  v_def text := pg_get_functiondef('public.upsert_food_cache(jsonb)'::regprocedure);
  v_anchor text := E'IF v_barcode IS NULL OR v_name IS NULL THEN\n        CONTINUE;\n      END IF;';
  v_patched text;
BEGIN
  IF position('rest:' IN v_def) > 0 THEN
    RAISE NOTICE 'upsert_food_cache already skips restaurant keys';
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'upsert_food_cache does not have the expected shape; patch it by hand';
  END IF;
  v_patched := replace(
    v_def,
    v_anchor,
    v_anchor || E'\n\n      -- Saker''s restaurant items are loaded by migration only.\n      IF v_barcode LIKE ''rest:%'' THEN\n        CONTINUE;\n      END IF;'
  );
  EXECUTE v_patched;
END
$patch$;
