-- Forward only: passport social posts carry the race medal, not the old event badge.
--
-- build_passport_post_payload() gains a 'collectible' object copied from the entry's
-- metadata_payload.collectible: the medal theme, tier and label, the catalog race and distance
-- ids (the medal art key) and the town. Only these public race fields are copied; the listing
-- source and review state stay on the entry. Null for entries logged without a catalog race.
-- The app draws the medal from it on the feed, profile and post pages.
--
-- Existing passport posts get the same object added to their stored passport_payload, so they
-- show the medal without being re-shared. The rest of the payload is unchanged.

BEGIN;

-- The public race fields of an entry's collectible metadata, or null.
CREATE FUNCTION private.passport_post_collectible(p_metadata jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN jsonb_typeof(p_metadata -> 'collectible') = 'object' THEN
      NULLIF(
        jsonb_strip_nulls(jsonb_build_object(
          'theme', p_metadata #>> '{collectible,theme}',
          'tier', p_metadata #>> '{collectible,tier}',
          'medal_label', p_metadata #>> '{collectible,medal_label}',
          'catalog_event_id', p_metadata #>> '{collectible,catalog_event_id}',
          'catalog_race_id', p_metadata #>> '{collectible,catalog_race_id}',
          'city', p_metadata #>> '{collectible,city}'
        )),
        '{}'::jsonb
      )
  END;
$function$;

REVOKE ALL ON FUNCTION private.passport_post_collectible(jsonb) FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.passport_post_collectible(jsonb) IS
  'Medal fields of a passport entry''s collectible metadata for its social post payload.';

CREATE OR REPLACE FUNCTION public.build_passport_post_payload(p_participation_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'participation_id', uep.id,
        'event_instance_id', ei.id,
        'title', COALESCE(NULLIF(oe.name, ''), ei.name, 'Event Passport'),
        'subtitle', concat_ws(
          ' • ',
          NULLIF(st.display_name, ''),
          to_char(ei.date, 'Mon FMDD, YYYY')
        ),
        'athlete_name',
          COALESCE(
            NULLIF(btrim(up.display_name), ''),
            NULLIF(btrim(up.username), '')
          ),
        'result_time',
          public.passport_badge_result_time(
            uep.metrics_type,
            uep.metrics_payload,
            uep.official_time_seconds
          ),
        'result_label',
          public.passport_badge_result_label(
            uep.metrics_type,
            uep.metrics_payload,
            uep.official_time_seconds
          ),
        'result_type_label',
          public.passport_badge_result_type_label(
            uep.sport_key,
            oe.distance_category,
            st.display_name
          ),
        'sport_key', uep.sport_key,
        'metrics_type', uep.metrics_type,
        'metrics_payload', uep.metrics_payload,
        'event_date', ei.date,
        'verification_status', uep.verification_status,
        'primary_metric',
          public.passport_metric_summary(uep.metrics_type, uep.metrics_payload),
        'passport_image_url',
          COALESCE(
            NULLIF(uep.passport_image_storage_path, ''),
            NULLIF(uep.metadata_payload ->> 'passport_image_url', '')
          ),
        'passport_media',
          public.build_private_media_reference(
            uep.passport_image_storage_path,
            NULLIF(uep.metadata_payload ->> 'passport_image_url', '')
          ),
        'svg_url', oe.official_svg_url,
        'svg_asset', CASE
          WHEN oe.official_svg_url IS NOT NULL THEN NULL
          ELSE COALESCE(
            st.default_svg_asset,
            CASE uep.metrics_type
              WHEN 'endurance' THEN 'assets/passport/endurance.svg'
              WHEN 'multisport' THEN 'assets/passport/multisport.svg'
              WHEN 'obstacle_race' THEN 'assets/passport/obstacle_race.svg'
              WHEN 'hyrox' THEN 'assets/passport/hyrox.svg'
              WHEN 'powerlifting' THEN 'assets/passport/powerlifting.svg'
              ELSE 'assets/passport/generic.svg'
            END
          )
        END,
        'environment_stamp',
          NULLIF(uep.metadata_payload ->> 'environment_stamp', ''),
        'canonical_distance_meters',
          COALESCE(ei.canonical_distance_meters, oe.canonical_distance_meters),
        'art_seed_input',
          uep.user_id::TEXT || '|' || ei.date::TEXT || '|' || uep.sport_key ||
          '|' || COALESCE(ei.official_event_id::TEXT, lower(ei.name)),
        'collectible', private.passport_post_collectible(uep.metadata_payload)
      )
      FROM public.user_event_participations uep
      JOIN public.event_instances ei ON ei.id = uep.event_instance_id
      LEFT JOIN public.user_profiles up ON up.id = uep.user_id
      LEFT JOIN public.official_events oe ON oe.id = ei.official_event_id
      LEFT JOIN public.sport_types st ON st.key = uep.sport_key
      WHERE uep.id = p_participation_id
    ),
    '{}'::JSONB
  );
$function$;

-- Existing passport posts: add the medal fields to the stored payload. Only rows that lack
-- them and whose entry has them; updated_at is left alone so feeds do not reorder.
UPDATE public.user_posts AS p
   SET passport_payload = p.passport_payload || jsonb_build_object(
         'collectible', private.passport_post_collectible(uep.metadata_payload))
  FROM public.user_event_participations AS uep
 WHERE uep.id = p.passport_entry_id
   AND p.passport_payload <> '{}'::jsonb
   AND NOT (p.passport_payload ? 'collectible')
   AND private.passport_post_collectible(uep.metadata_payload) IS NOT NULL;

COMMIT;
