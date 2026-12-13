-- Clear legacy external badge URLs so badge delivery fails closed until the
-- admin badge generator republishes them into the hosted storage bucket.

with legacy_badges as (
  select
    id,
    official_svg_url,
    case
      when jsonb_typeof(metadata) = 'object' then metadata
      else '{}'::jsonb
    end as metadata_object
  from public.official_events
  where official_svg_url is not null
    and official_svg_url not like '%/storage/v1/object/public/event-badges/%'
)
update public.official_events oe
set
  metadata = case
    when legacy_badges.metadata_object ? 'source_svg_url' then legacy_badges.metadata_object
    else jsonb_set(
      legacy_badges.metadata_object,
      '{source_svg_url}',
      to_jsonb(legacy_badges.official_svg_url),
      true
    )
  end,
  official_svg_url = null,
  badge_hash = null
from legacy_badges
where oe.id = legacy_badges.id;
