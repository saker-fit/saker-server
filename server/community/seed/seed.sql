-- Saker's shared reference data: the exercise library, the built-in training
-- templates and the equipment brand list. Safe to run on every start: rows
-- that already exist are left alone, so local edits are never overwritten.
\set exercises `cat /saker/seed/exercises.json`
\set templates `cat /saker/seed/templates.json`
\set template_versions `cat /saker/seed/template_versions.json`
\set equipment_brands `cat /saker/seed/equipment_brands.json`

begin;

insert into public.exercises
select * from jsonb_populate_recordset(null::public.exercises, :'exercises'::jsonb)
on conflict do nothing;

insert into public.equipment_brands
select * from jsonb_populate_recordset(null::public.equipment_brands, :'equipment_brands'::jsonb)
on conflict do nothing;

-- A template points at its latest version and each version points back at its
-- template, so templates go in first without the pointer.
create temporary table saker_seed_templates on commit drop as
select * from jsonb_populate_recordset(null::public.templates, :'templates'::jsonb);

insert into public.templates
select (jsonb_populate_record(null::public.templates,
        to_jsonb(t) || jsonb_build_object('latest_version_id', null))).*
from saker_seed_templates t
on conflict do nothing;

insert into public.template_versions
select * from jsonb_populate_recordset(null::public.template_versions, :'template_versions'::jsonb)
on conflict do nothing;

update public.templates p
set latest_version_id = t.latest_version_id
from saker_seed_templates t
where p.id = t.id
  and p.latest_version_id is null
  and exists (select 1 from public.template_versions v where v.id = t.latest_version_id);

commit;

-- The race list for the Event Passport, and the medals already drawn for it.
-- The app loads medal pictures from Saker's public medal host.
\set races `zcat /saker/seed/races.json.gz`
\set race_distances `zcat /saker/seed/race_distances.json.gz`
\set race_medals `cat /saker/seed/race_medals.json`

begin;

insert into public.race_catalog
  (id, source, source_race_id, name, city, state, timezone, date, url, theme)
select id, source, source_race_id, name, city, state, timezone, date, url, theme
from jsonb_populate_recordset(null::public.race_catalog, :'races'::jsonb)
on conflict do nothing;

insert into public.race_catalog_distances
  (id, race_id, name, date, start_local, start_at_utc, event_type, sport,
   sport_key, distance_m, distance_raw, medal_label, tier, theme)
select id, race_id, name, date, start_local, start_at_utc, event_type, sport,
       sport_key, distance_m, distance_raw, medal_label, tier, theme
from jsonb_populate_recordset(null::public.race_catalog_distances, :'race_distances'::jsonb)
on conflict do nothing;

insert into public.race_medals (medal_key, race_year_id, status, art_key, label_in_art)
select medal_key, race_year_id, 'ready', art_key, label_in_art
from jsonb_populate_recordset(null::public.race_medals, :'race_medals'::jsonb)
on conflict do nothing;

commit;
