-- The query behind lib/supabase/schema-snapshot.json.
--
-- Run it read-only against the PRODUCTION database (Supabase SQL editor, or the
-- Supabase connector's execute_sql), save the single JSON result to a file, and
-- pass that file to `npm run db:snapshot -- <file>`. Capture from production,
-- not from a replay of the backend repository's main branch: main can hold
-- migrations that are not applied yet.
--
-- It reads names and types only (no rows): every column of every public table,
-- the public enums, and the public functions that the `authenticated` role or
-- the service role may call. From the other schemas only the names of tables that hold rows
-- about a person, with the columns that say so: tests/web-auth/data-export.test.ts uses them
-- to check that "Download all my data" includes or explains every one.
with cols as (
  select c.table_name,
         string_agg(
           c.column_name || ':' || c.udt_name
             || case when c.is_nullable = 'YES' then '?' else '' end
             || case when c.column_default is not null or c.is_identity = 'YES' or c.is_generated = 'ALWAYS' then '=' else '' end,
           ',' order by c.ordinal_position) as spec
    from information_schema.columns c
   where c.table_schema = 'public'
   group by 1),
fn as (
  select p.proname,
         pg_get_function_identity_arguments(p.oid) || '|' || p.pronargdefaults || '|'
           || case when p.proretset then 'setof ' else '' end || format_type(p.prorettype, null) || '|'
           || case when has_function_privilege('authenticated', p.oid, 'execute') then 'a' else 's' end as spec
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prokind = 'f'
     and p.prorettype <> 'trigger'::regtype
     and p.prorettype <> 'event_trigger'::regtype
     and (has_function_privilege('authenticated', p.oid, 'execute')
          or has_function_privilege('service_role', p.oid, 'execute'))),
fns as (select proname, json_agg(spec order by spec) as overloads from fn group by 1),
enums as (
  select t.typname, string_agg(e.enumlabel, '|' order by e.enumsortorder) as labels
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    join pg_enum e on e.enumtypid = t.oid
   where n.nspname = 'public'
   group by 1),
others as (
  select n.nspname || '.' || c.relname as table_name, string_agg(a.attname, ',' order by a.attnum) as people
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
   where n.nspname in ('private', 'saker_fed')
     and c.relkind in ('r', 'p')
     and a.atttypid = 'uuid'::regtype
     and a.attname ~ '(^|_)(user|owner|author|actor|reporter|recipient|host|creator|member|athlete|coach|sender|friend|inviter)(_id)?$|^created_by'
   group by 1)
select json_build_object('saker_schema_snapshot_v1', json_build_object(
  'project', 'yhjrpgjglzzwgzvffjmv',
  'latest_migration', (select max(version) from supabase_migrations.schema_migrations),
  'migration_count', (select count(*) from supabase_migrations.schema_migrations),
  'tables', (select json_object_agg(table_name, spec order by table_name) from cols),
  'other_tables', (select coalesce(json_object_agg(table_name, people order by table_name), '{}'::json) from others),
  'enums', (select coalesce(json_object_agg(typname, labels order by typname), '{}'::json) from enums),
  'functions', (select json_object_agg(proname, overloads order by proname) from fns)
)) as snapshot;
