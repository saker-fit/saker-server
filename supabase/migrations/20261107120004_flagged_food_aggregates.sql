-- Exact, bounded Ops food summaries. No arbitrary SQL or additional client grants.
BEGIN;
CREATE FUNCTION public.admin_flagged_foods_summary(
  p_search text DEFAULT NULL, p_status text DEFAULT NULL, p_page integer DEFAULT 1
) RETURNS TABLE (
  barcode text, food_name text, food_brand text, is_verified boolean,
  flag_count bigint, first_flagged_at timestamptz, last_flagged_at timestamptz, review_status text
) LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $function$
BEGIN
  IF current_user <> 'service_role' THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_page IS NULL OR p_page < 1 OR p_page > 1000000
    OR (p_search IS NOT NULL AND char_length(p_search) > 100)
    OR (p_status IS NOT NULL AND p_status NOT IN ('', 'open', 'resolved', 'ignored')) THEN
    RAISE EXCEPTION 'Invalid summary filters.' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT f.barcode, fc.name, fc.brand, coalesce(fc.is_verified, false),
      count(f.id), min(f.created_at), max(f.created_at), coalesce(r.status, 'open')
    FROM public.food_flags f
    LEFT JOIN public.food_cache fc ON fc.barcode = f.barcode
    LEFT JOIN public.food_flag_reviews r ON r.barcode = f.barcode
    WHERE (p_search IS NULL OR btrim(p_search) = '' OR
      strpos(lower(f.barcode), lower(btrim(p_search))) > 0 OR
      strpos(lower(coalesce(fc.name, '')), lower(btrim(p_search))) > 0)
      AND (p_status IS NULL OR p_status = '' OR coalesce(r.status, 'open') = p_status)
    GROUP BY f.barcode, fc.name, fc.brand, fc.is_verified, r.status
    ORDER BY max(f.created_at) DESC, f.barcode ASC
    LIMIT 51 OFFSET ((p_page::bigint - 1) * 50);
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_flagged_foods_summary(text,text,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_flagged_foods_summary(text,text,integer) TO service_role;
COMMENT ON FUNCTION public.admin_flagged_foods_summary(text,text,integer) IS
  'Server Ops only: exact all-row aggregates, stable 50-row pages and one lookahead; never a raw SQL endpoint.';
NOTIFY pgrst, 'reload schema';
COMMIT;
