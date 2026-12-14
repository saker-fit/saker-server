-- Adjustments a self-hosted server needs on top of Saker's own migrations.
-- Safe to run on every start.
--
-- Saker's database rules name Saker Cloud's storage address when they check
-- that a profile picture or post picture belongs to its owner. On this server
-- those pictures live at this server's address, so the same rules are pointed
-- here. When the address changes (a new domain, or a quick tunnel's new
-- address), the rules are moved from the address recorded last time to the
-- new one. Run with: psql -v origin=https://your.domain
select set_config('saker_community.origin', :'origin', false);
create table if not exists saker_community.server_origin (
  only_row boolean primary key default true check (only_row),
  origin text not null
);
revoke all on saker_community.server_origin from public;

do $$
declare
  cloud constant text := 'https://yhjrpgjglzzwgzvffjmv.supabase.co';
  cloud_pattern constant text := 'https://yhjrpgjglzzwgzvffjmv\.supabase\.co';
  here constant text := current_setting('saker_community.origin');
  here_pattern constant text :=
    regexp_replace(here, '([.\\+*?\[\]^$(){}|-])', '\\\1', 'g');
  previous text := (select origin from saker_community.server_origin);
  previous_pattern text;
  item record;
  definition text;
begin
  if here !~ '^https?://[a-z0-9.:-]+$' then
    raise exception 'The server address is not usable.';
  end if;
  if previous = here or previous !~ '^https?://[a-z0-9.:-]+$' then
    previous := null;
  end if;
  previous_pattern := regexp_replace(previous, '([.\\+*?\[\]^$(){}|-])', '\\\1', 'g');

  for item in
    select con.oid, con.conrelid::regclass as relation, con.conname,
           pg_get_constraintdef(con.oid) as definition
      from pg_constraint con
      join pg_namespace n on n.oid = con.connamespace
     where n.nspname in ('public', 'private')
       and con.contype = 'c'
       and (pg_get_constraintdef(con.oid) like '%yhjrpgjglzzwgzvffjmv%'
            or (previous is not null
                and strpos(pg_get_constraintdef(con.oid), previous_pattern) > 0))
  loop
    definition := replace(item.definition, cloud_pattern, here_pattern);
    definition := replace(definition, cloud, here);
    if previous is not null then
      definition := replace(definition, previous_pattern, here_pattern);
      definition := replace(definition, previous, here);
    end if;
    execute format('alter table %s drop constraint %I', item.relation, item.conname);
    execute format('alter table %s add constraint %I %s not valid',
                   item.relation, item.conname, definition);
  end loop;

  for item in
    select p.oid, pg_get_functiondef(p.oid) as definition
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private')
       and p.prokind = 'f'
       and (p.prosrc like '%yhjrpgjglzzwgzvffjmv%'
            or (previous is not null and strpos(p.prosrc, previous_pattern) > 0))
  loop
    definition := replace(item.definition, cloud_pattern, here_pattern);
    definition := replace(definition, cloud, here);
    if previous is not null then
      definition := replace(definition, previous_pattern, here_pattern);
      definition := replace(definition, previous, here);
    end if;
    execute definition;
  end loop;

  -- Profile pictures saved under the old address move to the new one, so
  -- editing a profile still passes the picture rule above. Pictures in posts
  -- made before the change keep the old address.
  if previous is not null then
    begin
      update public.user_profiles
         set avatar_url = here || substr(avatar_url, length(previous) + 1)
       where starts_with(avatar_url, previous || '/storage/v1/');
    exception
      when others then
        raise warning 'Profile pictures keep the old address: % %', sqlstate, sqlerrm;
    end;
  end if;

  insert into saker_community.server_origin (origin) values (here)
  on conflict (only_row) do update set origin = excluded.origin;
end
$$;

-- Push notifications: the database wakes this server's own push-sender
-- (20261212130000_push_notifications.sql). Both Vault secrets are created
-- once and kept; a failure here only leaves push off.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'push_sender_url') then
    perform vault.create_secret('http://functions:9000/push-sender', 'push_sender_url',
                                'Saker push-sender on this server');
  end if;
  if not exists (select 1 from vault.secrets where name = 'push_sender_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'),
                                'push_sender_secret',
                                'Shared by the database and push-sender on this server');
  end if;
exception
  when others then
    raise warning 'Push notifications stay off: % %', sqlstate, sqlerrm;
end
$$;
