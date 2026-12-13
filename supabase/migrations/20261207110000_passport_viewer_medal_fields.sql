-- Forward only: other people's profiles show the designed race medal.
--
-- get_safe_passport_entries (the read for someone else's Passport) left out metadata_payload, so
-- the app lost metadata_payload.collectible: the catalog ids that name the medal (medal key =
-- catalog_event_id), its theme, tier, label and town. The profile then drew a plain derived
-- medal instead of the designed art, although the art was ready. The owner's own read uses the
-- table and was unaffected.
--
-- This version returns a metadata_payload that holds only those medal fields:
--   {"collectible": {"theme", "tier", "medal_label", "city", "catalog_race_id",
--                    "catalog_event_id"}}
-- (absent keys are left out; entries without a collectible get '{}'). Everything else in
-- metadata_payload (bib numbers, match/weather/distance sources, image URLs, notes) stays
-- server-private, as before. The race and town are already public through the event instance
-- and the catalog. The rest of the function is unchanged from the live definition
-- (20261206100000, DBF5-03). The new column is last, so older apps that read by name are
-- unaffected.

BEGIN;

DROP FUNCTION IF EXISTS public.get_safe_passport_entries(uuid, integer);

CREATE FUNCTION public.get_safe_passport_entries(p_target_user_id uuid, p_limit integer DEFAULT 100)
 RETURNS TABLE(id uuid, user_id uuid, event_instance_id uuid, sport_key text, metrics_type text, metrics_payload jsonb, official_time_seconds integer, is_pinned_highlight boolean, pin_order smallint, verification_status text, passport_media jsonb, created_at timestamp with time zone, updated_at timestamp with time zone, event_instance jsonb, metadata_payload jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _caller UUID := auth.uid();
  _vis RECORD;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Intended future consumer behavior:
  --   * cross-user passport/profile reads should switch to this RPC
  --   * owner self-edit/update flows should continue using the owner-only table
  --     path or write RPCs until the dedicated cutover batch lands
  --   * proof fields, verification notes, deleted state, custom-instance ownership
  --     internals and metadata_payload (apart from the collectible medal fields) stay
  --     server-private here
  IF NOT public._can_see_user(_caller, p_target_user_id)
     OR NOT public._can_see_section(_caller, p_target_user_id, 'show_hardware') THEN
    RETURN;
  END IF;

  -- Round 5 (DBF5-03): finish times and results follow share_run_performances (lift
  -- numbers for powerlifting) with athlete_stats_visibility; the owner sees everything.
  -- metrics_payload keeps its keys (the app requires an object), values NULL.
  SELECT * INTO _vis FROM private.saker_post_viewer_visibility(_caller, p_target_user_id);

  RETURN QUERY
  SELECT
    uep.id,
    uep.user_id,
    uep.event_instance_id,
    uep.sport_key,
    uep.metrics_type,
    CASE WHEN private.saker_passport_results_visible(uep.metrics_type, _vis.run_performances, _vis.lifts)
         THEN uep.metrics_payload
         ELSE private.saker_jsonb_null_values(uep.metrics_payload) END,
    CASE WHEN private.saker_passport_results_visible(uep.metrics_type, _vis.run_performances, _vis.lifts)
         THEN uep.official_time_seconds END,
    uep.is_pinned_highlight,
    uep.pin_order,
    uep.verification_status,
    public.build_private_media_reference(
      uep.passport_image_storage_path,
      NULLIF(uep.metadata_payload ->> 'passport_image_url', '')
    ) AS passport_media,
    uep.created_at,
    uep.updated_at,
    jsonb_strip_nulls(
      jsonb_build_object(
        'id', ei.id,
        'official_event_id', ei.official_event_id,
        'name', ei.name,
        'date', ei.date,
        'sport_key', ei.sport_key,
        'location_string', ei.location_string,
        'canonical_distance_meters', COALESCE(
          ei.canonical_distance_meters,
          oe.canonical_distance_meters
        ),
        'start_at_utc', COALESCE(ei.start_at_utc, oe.start_at_utc),
        'timezone_name', COALESCE(ei.timezone_name, oe.timezone_name),
        'latitude', COALESCE(ei.latitude, oe.latitude),
        'longitude', COALESCE(ei.longitude, oe.longitude),
        'official_event', CASE
          WHEN oe.id IS NULL THEN NULL
          ELSE jsonb_strip_nulls(
            jsonb_build_object(
              'id', oe.id,
              'name', oe.name,
              'date', oe.date,
              'sport_key', oe.sport_key,
              'location', oe.location,
              'distance_category', oe.distance_category,
              'official_svg_url', oe.official_svg_url,
              'canonical_distance_meters', oe.canonical_distance_meters,
              'start_at_utc', oe.start_at_utc,
              'timezone_name', oe.timezone_name,
              'latitude', oe.latitude,
              'longitude', oe.longitude,
              'is_published', oe.is_published
            )
          )
        END,
        'sport_type', jsonb_strip_nulls(
          jsonb_build_object(
            'key', st.key,
            'display_name', st.display_name,
            'category', st.category,
            'metrics_type', st.metrics_type,
            'default_svg_asset', st.default_svg_asset,
            'is_active', st.is_active
          )
        )
      )
    ) AS event_instance,
    CASE WHEN jsonb_typeof(uep.metadata_payload -> 'collectible') = 'object'
         THEN jsonb_build_object(
                'collectible',
                jsonb_strip_nulls(jsonb_build_object(
                  'theme', uep.metadata_payload -> 'collectible' ->> 'theme',
                  'tier', uep.metadata_payload -> 'collectible' ->> 'tier',
                  'medal_label', uep.metadata_payload -> 'collectible' ->> 'medal_label',
                  'city', uep.metadata_payload -> 'collectible' ->> 'city',
                  'catalog_race_id', uep.metadata_payload -> 'collectible' ->> 'catalog_race_id',
                  'catalog_event_id', uep.metadata_payload -> 'collectible' ->> 'catalog_event_id'
                ))
              )
         ELSE '{}'::jsonb END AS metadata_payload
    FROM public.user_event_participations uep
    JOIN public.event_instances ei
      ON ei.id = uep.event_instance_id
    LEFT JOIN public.official_events oe
      ON oe.id = ei.official_event_id
    LEFT JOIN public.sport_types st
      ON st.key = COALESCE(ei.sport_key, uep.sport_key)
   WHERE uep.user_id = p_target_user_id
     AND uep.deleted_at IS NULL
   ORDER BY uep.created_at DESC, uep.id DESC
   LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_safe_passport_entries(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_safe_passport_entries(uuid, integer) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_safe_passport_entries(uuid, integer) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
