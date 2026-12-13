begin;

create or replace function public.create_user_profile_on_signup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  safe_display_name text := left(
    coalesce(
      nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'displayName'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'name'), '')
    ),
    80
  );
  requested_username text := lower(btrim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  safe_username text := case
    when requested_username ~ '^[a-z0-9_]{3,24}$' then requested_username
    else null
  end;
begin
  insert into public.profiles (id, display_name, created_at)
  values (new.id, safe_display_name, now())
  on conflict (id) do update
    set display_name = excluded.display_name
  where nullif(btrim(public.profiles.display_name), '') is null
    and excluded.display_name is not null;

  if safe_username is not null and exists (
    select 1
    from public.user_profiles profile
    where lower(profile.username) = safe_username
      and profile.id <> new.id
  ) then
    raise exception 'that username is already taken.' using errcode = '23505';
  end if;

  begin
    insert into public.user_profiles (id, display_name, username)
    values (new.id, safe_display_name, safe_username)
    on conflict (id) do update
      set
        display_name = case
          when nullif(btrim(public.user_profiles.display_name), '') is null
            then excluded.display_name
          else public.user_profiles.display_name
        end,
        username = case
          when nullif(btrim(public.user_profiles.username), '') is null
            then excluded.username
          else public.user_profiles.username
        end,
        updated_at = now()
    where (
        nullif(btrim(public.user_profiles.display_name), '') is null
        and excluded.display_name is not null
      )
      or (
        nullif(btrim(public.user_profiles.username), '') is null
        and excluded.username is not null
      );
  exception
    when unique_violation then
      if safe_username is not null then
        raise exception 'that username is already taken.' using errcode = '23505';
      end if;

      raise;
  end;

  insert into public.user_settings (id, user_id, created_at, updated_at)
  values (new.id, new.id, now(), now())
  on conflict (user_id) do nothing;

  return new;
end;
$$;

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  safe_display_name text := left(
    coalesce(
      nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'displayName'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(new.raw_user_meta_data ->> 'name'), '')
    ),
    80
  );
  requested_username text := lower(btrim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  safe_username text := case
    when requested_username ~ '^[a-z0-9_]{3,24}$' then requested_username
    else null
  end;
begin
  insert into public.profiles (id, display_name, created_at)
  values (new.id, safe_display_name, now())
  on conflict (id) do update
    set display_name = excluded.display_name
  where nullif(btrim(public.profiles.display_name), '') is null
    and excluded.display_name is not null;

  if safe_username is not null and exists (
    select 1
    from public.user_profiles profile
    where lower(profile.username) = safe_username
      and profile.id <> new.id
  ) then
    raise exception 'that username is already taken.' using errcode = '23505';
  end if;

  begin
    insert into public.user_profiles (id, display_name, username)
    values (new.id, safe_display_name, safe_username)
    on conflict (id) do update
      set
        display_name = case
          when nullif(btrim(public.user_profiles.display_name), '') is null
            then excluded.display_name
          else public.user_profiles.display_name
        end,
        username = case
          when nullif(btrim(public.user_profiles.username), '') is null
            then excluded.username
          else public.user_profiles.username
        end,
        updated_at = now()
    where (
        nullif(btrim(public.user_profiles.display_name), '') is null
        and excluded.display_name is not null
      )
      or (
        nullif(btrim(public.user_profiles.username), '') is null
        and excluded.username is not null
      );
  exception
    when unique_violation then
      if safe_username is not null then
        raise exception 'that username is already taken.' using errcode = '23505';
      end if;

      raise;
  end;

  insert into public.user_settings (id, user_id, created_at, updated_at)
  values (new.id, new.id, now(), now())
  on conflict (user_id) do nothing;

  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgname = 'on_auth_user_created'
      and tgrelid = 'auth.users'::regclass
  ) then
    create trigger on_auth_user_created
      after insert on auth.users
      for each row execute function public.create_user_profile_on_signup();
  end if;
end $$;

commit;
