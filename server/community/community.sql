-- Adjustments a self-hosted server needs on top of Saker's own migrations.
-- Safe to run on every start.
--
-- Saker's database rules name Saker Cloud's storage address when they check
-- that a profile picture or post picture belongs to its owner. On this server
-- those pictures live at this server's address, so the same rules are pointed
-- here. Run with: psql -v origin=https://your.domain
select set_config('saker_community.origin', :'origin', false);

do $$
declare
  cloud constant text := 'https://yhjrpgjglzzwgzvffjmv.supabase.co';
  cloud_pattern constant text := 'https://yhjrpgjglzzwgzvffjmv\.supabase\.co';
  here constant text := current_setting('saker_community.origin');
  here_pattern constant text :=
    regexp_replace(here, '([.\\+*?\[\]^$(){}|-])', '\\\1', 'g');
  item record;
  definition text;
begin
  if here !~ '^https?://[a-z0-9.:-]+$' then
    raise exception 'The server address is not usable.';
  end if;

  for item in
    select con.oid, con.conrelid::regclass as relation, con.conname,
           pg_get_constraintdef(con.oid) as definition
      from pg_constraint con
      join pg_namespace n on n.oid = con.connamespace
     where n.nspname in ('public', 'private')
       and con.contype = 'c'
       and pg_get_constraintdef(con.oid) like '%yhjrpgjglzzwgzvffjmv%'
  loop
    definition := replace(item.definition, cloud_pattern, here_pattern);
    definition := replace(definition, cloud, here);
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
       and p.prosrc like '%yhjrpgjglzzwgzvffjmv%'
  loop
    definition := replace(item.definition, cloud_pattern, here_pattern);
    definition := replace(definition, cloud, here);
    execute definition;
  end loop;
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
