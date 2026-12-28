-- Better ranking for restaurant search (thread: add fast food chains).
--
-- With 16 chains loaded, the whole-query score alone ranked other chains'
-- items as high as the one asked for ("wendys frosty" showed Fanta first,
-- "chikfila sandwich" showed Popeyes first). The score is now the average
-- of the old whole-query score and how well each query word (3+ letters)
-- matches the name, so every word the user typed counts. The filter that
-- decides what matches at all is unchanged (whole-query score >= 0.45).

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
           lower(public.unaccent(left(coalesce(p_query, ''), 100))) AS w,
           array(
             SELECT public.saker_compact_food_text(t)
             FROM regexp_split_to_table(lower(public.unaccent(left(coalesce(p_query, ''), 100))), '\s+') AS t
             WHERE length(public.saker_compact_food_text(t)) >= 3
           ) AS words
  ),
  scored AS (
    SELECT f.*,
           -- Compacted text forgives "chicfila" vs "Chick-fil-A"; the plain
           -- words keep whole-word matches ("nuggets") at the top.
           greatest(
             public.word_similarity(q.c, public.saker_compact_food_text(f.name)),
             public.word_similarity(q.w, lower(public.unaccent(f.name)))
           ) AS base,
           (
             SELECT coalesce(avg(greatest(
                      public.word_similarity(x, lower(public.unaccent(f.name))),
                      public.word_similarity(x, public.saker_compact_food_text(f.name))
                    )), 0)
             FROM unnest(q.words) AS x
           ) AS per_word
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
         serving_description, serving_nutrition,
         (0.5 * base + 0.5 * per_word)::real AS score
  FROM scored
  WHERE base >= 0.45
  ORDER BY score DESC, length(name), name
  LIMIT 20
$$;

REVOKE ALL ON FUNCTION public.search_restaurant_foods(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_restaurant_foods(text) TO authenticated;
