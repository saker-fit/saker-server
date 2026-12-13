BEGIN;
CREATE FUNCTION public.admin_open_flagged_food_count()
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $function$
BEGIN
  IF current_user <> 'service_role' THEN RAISE EXCEPTION 'Service role required.' USING ERRCODE='42501'; END IF;
  RETURN (SELECT count(DISTINCT f.barcode) FROM public.food_flags f
    LEFT JOIN public.food_flag_reviews r ON r.barcode=f.barcode
    WHERE coalesce(r.status,'open')='open');
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_open_flagged_food_count() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_open_flagged_food_count() TO service_role;
COMMENT ON FUNCTION public.admin_open_flagged_food_count() IS 'Server Ops only: exact open barcode count without Data API row truncation.';
NOTIFY pgrst,'reload schema';
COMMIT;
