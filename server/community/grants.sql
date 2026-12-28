-- Keeps this server's database access rules the way Saker set them.
-- Safe to run on every start; a server whose rules are right is not touched.
--
-- A server restored with version 0.10.x of this kit came back with access rules
-- wider than they should be, and backups made of it carry them along. grants.tsv
-- lists the right ones, made from a fresh install of this version. Where one of
-- Saker's tables, views, sequences or functions gives the app's roles more than
-- the list says, it is put back to the list. Other roles and objects Saker did
-- not make are left alone.
--
--   psql -Atq -f grants.sql                compares with /saker/grants.tsv, repairs,
--                                          and prints how many objects it repaired
--   psql -Atq -F $'\t' -v print=1 -f ...   prints this database's own list
begin;
set local search_path = '';
-- Only the public schema has default grants that a restore could widen, and only
-- it is served to the app, so only it is listed.
create temp view saker_kit_grants as
with objects as (
  select 'TABLE' as kind, c.oid::regclass::text as object, c.relowner as owner,
         coalesce(c.relacl, acldefault('r', c.relowner)) as acl, null::text as col,
         c.oid, 'pg_class'::regclass as class
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
  union all
  select 'TABLE', c.oid::regclass::text, c.relowner, a.attacl, quote_ident(a.attname),
         c.oid, 'pg_class'::regclass
    from pg_class c join pg_attribute a on a.attrelid = c.oid
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
     and a.attacl is not null and not a.attisdropped
  union all
  select 'SEQUENCE', c.oid::regclass::text, c.relowner,
         coalesce(c.relacl, acldefault('s', c.relowner)), null, c.oid, 'pg_class'::regclass
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
  union all
  select 'ROUTINE', p.oid::regprocedure::text, p.proowner,
         coalesce(p.proacl, acldefault('f', p.proowner)), null, p.oid, 'pg_proc'::regclass
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
  union all
  -- What new objects get by themselves.
  select 'DEFAULT', kinds.name, null,
         (select d.defaclacl from pg_default_acl d
           where pg_get_userbyid(d.defaclrole) = 'postgres' and d.defaclnamespace = 'public'::regnamespace
             and d.defaclobjtype = kinds.letter), null, null, null
    from (values ('TABLES', 'r'::"char"), ('SEQUENCES', 'S'), ('FUNCTIONS', 'f')) as kinds (name, letter)
), grants as (
  select o.kind, o.object, coalesce(r.rolname, 'PUBLIC') as grantee,
         a.privilege_type || coalesce(' (' || o.col || ')', '') as privilege
    from objects o cross join lateral aclexplode(o.acl) a
    left join pg_roles r on r.oid = a.grantee
   where a.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role')
)
-- Every object has a row, so one that nobody may use is listed too.
select distinct o.kind, o.object, coalesce(g.grantee, '') as grantee,
       coalesce(g.privileges, '') as privileges
  from objects o
  left join (select kind, object, grantee,
                    string_agg(privilege, ', ' order by privilege collate "C") as privileges
               from grants group by kind, object, grantee) g
    on g.kind = o.kind and g.object = o.object
 where not exists (select 1 from pg_depend e
                    where e.classid = o.class and e.objid = o.oid and e.deptype = 'e');

\if :{?print}
select kind, object, grantee, privileges from saker_kit_grants
 order by kind collate "C", object collate "C", grantee collate "C";
\else
create temp table saker_kit_list (kind text, object text, grantee text, privileges text) on commit drop;
\copy saker_kit_list from '/saker/grants.tsv'

-- Who has more on what than the list says.
create temp table saker_kit_extra on commit drop as
select g.kind, g.object, g.grantee, l.privileges as listed
  from saker_kit_grants g
  left join saker_kit_list l on l.kind = g.kind and l.object = g.object and l.grantee = g.grantee
 where g.grantee <> ''
   and exists (select 1 from saker_kit_list o where o.kind = g.kind and o.object = g.object)
   and not string_to_array(g.privileges, ', ') <@ string_to_array(coalesce(l.privileges, ''), ', ');

do $$
declare
  item record;
  target text;
  prefix text;
begin
  if not exists (select 1 from saker_kit_list where kind = 'DEFAULT') then
    raise exception 'grants.tsv is not complete.';
  end if;
  for item in select * from saker_kit_extra order by kind, object, grantee loop
    prefix := case item.kind when 'DEFAULT'
      then 'alter default privileges for role postgres in schema public ' else '' end;
    target := case item.kind when 'DEFAULT' then item.object else item.kind || ' ' || item.object end;
    item.grantee := case item.grantee when 'PUBLIC' then 'public' else quote_ident(item.grantee) end;
    -- Taking a table's grants away takes its columns' grants too, so the list
    -- is given back in full.
    execute format('%srevoke all on %s from %s', prefix, target, item.grantee);
    if item.listed is not null then
      execute format('%sgrant %s on %s to %s', prefix, item.listed, target, item.grantee);
    end if;
  end loop;
end
$$;

select count(distinct (kind, object)) from saker_kit_extra;
\endif
drop view saker_kit_grants;
commit;
