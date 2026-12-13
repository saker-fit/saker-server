begin;

create extension if not exists pgcrypto;

create table if not exists public.user_blocks (
  id uuid primary key default gen_random_uuid(),
  blocker_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint ub_unique unique (blocker_id, blocked_id),
  constraint ub_no_self check (blocker_id <> blocked_id)
);

create table if not exists public.user_follows (
  id uuid primary key default gen_random_uuid(),
  follower_id uuid not null references auth.users(id) on delete cascade,
  following_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  constraint uf_unique unique (follower_id, following_id),
  constraint uf_no_self check (follower_id <> following_id),
  constraint user_follows_status_check check (status in ('pending', 'accepted'))
);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_blocks'::regclass
      and conname = 'ub_unique'
  ) then
    alter table public.user_blocks
      add constraint ub_unique unique (blocker_id, blocked_id);
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_follows'::regclass
      and conname = 'uf_unique'
  ) then
    alter table public.user_follows
      add constraint uf_unique unique (follower_id, following_id);
  end if;
end $$;

alter table public.user_privacy_settings
  add column if not exists allow_friends_arena_invites boolean not null default false,
  add column if not exists allow_friend_search_by_handle boolean not null default false;

comment on column public.user_privacy_settings.arena_presence_visible is
  'Opt-in: show Arena active status to accepted friends. Defaults false.';
comment on column public.user_privacy_settings.allow_friends_arena_invites is
  'Opt-in: allow accepted friends to invite this user to Arena rooms. Defaults false.';
comment on column public.user_privacy_settings.allow_friend_search_by_handle is
  'Opt-in: allow exact @handle friend search. Defaults false; no wildcard, UUID, or email search.';

create index if not exists idx_user_privacy_friend_search_handle
  on public.user_privacy_settings (user_id)
  where allow_friend_search_by_handle is true;

create index if not exists idx_blocks_blocker
  on public.user_blocks (blocker_id);

create index if not exists idx_blocks_blocked
  on public.user_blocks (blocked_id);

create index if not exists idx_follows_follower
  on public.user_follows (follower_id, status);

create index if not exists idx_follows_following
  on public.user_follows (following_id, status);

create index if not exists idx_follows_pair_status
  on public.user_follows (least(follower_id, following_id), greatest(follower_id, following_id), status);

alter table public.user_blocks enable row level security;
alter table public.user_follows enable row level security;

revoke all on table public.user_blocks from anon;
revoke all on table public.user_follows from anon;
grant select on table public.user_blocks to authenticated;
grant select on table public.user_follows to authenticated;
grant all on table public.user_blocks to service_role;
grant all on table public.user_follows to service_role;

drop policy if exists user_blocks_select on public.user_blocks;
create policy user_blocks_select
  on public.user_blocks
  for select
  to authenticated
  using ((select auth.uid()) = blocker_id);

drop policy if exists user_blocks_insert on public.user_blocks;
create policy user_blocks_insert
  on public.user_blocks
  for insert
  to authenticated
  with check ((select auth.uid()) = blocker_id);

drop policy if exists user_blocks_delete on public.user_blocks;
create policy user_blocks_delete
  on public.user_blocks
  for delete
  to authenticated
  using ((select auth.uid()) = blocker_id);

drop policy if exists user_follows_select on public.user_follows;
create policy user_follows_select
  on public.user_follows
  for select
  to authenticated
  using (
    (select auth.uid()) = follower_id
    or (select auth.uid()) = following_id
  );

create or replace function public.saker_are_friends(user_a uuid, user_b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(user_a <> user_b, false)
    and exists (
      select 1
      from public.user_follows follows
      where follows.status = 'accepted'
        and (
          (follows.follower_id = user_a and follows.following_id = user_b)
          or (follows.follower_id = user_b and follows.following_id = user_a)
        )
    )
    and not exists (
      select 1
      from public.user_blocks blocks
      where (blocks.blocker_id = user_a and blocks.blocked_id = user_b)
         or (blocks.blocker_id = user_b and blocks.blocked_id = user_a)
    );
$$;

create or replace function public.search_friend_candidates(query text)
returns table (
  user_id uuid,
  display_name text,
  handle text,
  avatar_url text,
  relationship_state text,
  request_id uuid
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  raw_query text := btrim(coalesce(query, ''));
  normalized_query text := lower(regexp_replace(btrim(coalesce(query, '')), '^@', ''));
begin
  if current_user_id is null then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if is_anonymous then
    raise exception 'saker account required' using errcode = '28000';
  end if;

  if raw_query = '' then
    return;
  end if;

  if normalized_query !~ '^[a-z0-9_]{3,24}$' then
    return;
  end if;

  return query
    with candidate as (
      select
        profile.id,
        profile.display_name,
        profile.username,
        profile.avatar_url,
        coalesce(privacy.allow_friend_search_by_handle, false) as handle_search_enabled
      from public.user_profiles profile
      left join public.user_privacy_settings privacy
        on privacy.user_id = profile.id
      where profile.id <> current_user_id
        and privacy.allow_friend_search_by_handle is true
        and lower(profile.username) = normalized_query
      limit 1
    )
    select
      candidate.id as user_id,
      coalesce(nullif(candidate.display_name, ''), candidate.username, 'Saker athlete') as display_name,
      case
        when candidate.handle_search_enabled or relation.status is not null then candidate.username
        else null
      end as handle,
      case
        when candidate.handle_search_enabled or relation.status is not null then candidate.avatar_url
        else null
      end as avatar_url,
      case
        when relation.status = 'accepted' then 'friend'
        when relation.status = 'pending' and relation.follower_id = current_user_id then 'outgoing_request'
        when relation.status = 'pending' and relation.following_id = current_user_id then 'incoming_request'
        else 'none'
      end as relationship_state,
      case
        when relation.status = 'pending' then relation.id
        else null
      end as request_id
    from candidate
    left join lateral (
      select
        follows.id,
        follows.status,
        follows.follower_id,
        follows.following_id,
        follows.created_at
      from public.user_follows follows
      where (
          follows.follower_id = current_user_id
          and follows.following_id = candidate.id
        )
        or (
          follows.follower_id = candidate.id
          and follows.following_id = current_user_id
        )
      order by
        case when follows.status = 'accepted' then 0 else 1 end,
        follows.created_at desc
      limit 1
    ) relation on true
    where not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_user_id and blocks.blocked_id = candidate.id)
           or (blocks.blocker_id = candidate.id and blocks.blocked_id = current_user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = candidate.id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      );
end;
$$;

create or replace function public.send_friend_request(target_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  relationship public.user_follows%rowtype;
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if target_user_id is null or current_user_id = target_user_id then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('saker_friend:' || least(current_user_id::text, target_user_id::text) || ':' || greatest(current_user_id::text, target_user_id::text))
  );

  if not exists (select 1 from public.user_profiles profile where profile.id = target_user_id) then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.user_blocks blocks
    where (blocks.blocker_id = current_user_id and blocks.blocked_id = target_user_id)
       or (blocks.blocker_id = target_user_id and blocks.blocked_id = current_user_id)
  ) then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.social_account_moderation moderation
    where moderation.user_id = target_user_id
      and moderation.is_suspended is true
      and moderation.lifted_at is null
  ) then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  select *
  into relationship
  from public.user_follows follows
  where (
      follows.follower_id = current_user_id
      and follows.following_id = target_user_id
    )
    or (
      follows.follower_id = target_user_id
      and follows.following_id = current_user_id
    )
  order by
    case when follows.status = 'accepted' then 0 else 1 end,
    follows.created_at desc
  limit 1;

  if relationship.id is null then
    insert into public.user_follows (follower_id, following_id, status)
    values (current_user_id, target_user_id, 'pending')
    on conflict on constraint uf_unique do nothing
    returning *
    into relationship;
  end if;

  if relationship.id is null then
    select *
    into relationship
    from public.user_follows follows
    where follows.follower_id = current_user_id
      and follows.following_id = target_user_id
    limit 1;
  end if;

  return jsonb_build_object(
    'request_id', relationship.id,
    'relationship_state',
      case
        when relationship.status = 'accepted' then 'friend'
        when relationship.follower_id = current_user_id then 'outgoing_request'
        else 'incoming_request'
      end
  );
end;
$$;

create or replace function public.accept_friend_request(request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  accepted public.user_follows%rowtype;
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  update public.user_follows follows
  set status = 'accepted'
  where follows.id = request_id
    and follows.following_id = current_user_id
    and follows.status = 'pending'
  returning *
  into accepted;

  if accepted.id is null then
    raise exception 'friend request not found' using errcode = '42501';
  end if;

  delete from public.user_follows follows
  where follows.follower_id = current_user_id
    and follows.following_id = accepted.follower_id
    and follows.status = 'pending';

  return jsonb_build_object(
    'request_id', accepted.id,
    'relationship_state', 'friend'
  );
end;
$$;

create or replace function public.decline_friend_request(request_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  delete from public.user_follows follows
  where follows.id = request_id
    and follows.following_id = current_user_id
    and follows.status = 'pending';
end;
$$;

create or replace function public.cancel_friend_request(request_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  delete from public.user_follows follows
  where follows.id = request_id
    and follows.follower_id = current_user_id
    and follows.status = 'pending';
end;
$$;

create or replace function public.remove_friend(target_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if target_user_id is null or current_user_id = target_user_id then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  delete from public.user_follows follows
  where (
      follows.follower_id = current_user_id
      and follows.following_id = target_user_id
    )
    or (
      follows.follower_id = target_user_id
      and follows.following_id = current_user_id
    );
end;
$$;

create or replace function public.block_user(target_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  if target_id is null or current_user_id = target_id then
    raise exception 'action not allowed' using errcode = '42501';
  end if;

  perform pg_advisory_xact_lock(
    hashtext('saker_friend:' || least(current_user_id::text, target_id::text) || ':' || greatest(current_user_id::text, target_id::text))
  );

  insert into public.user_blocks (blocker_id, blocked_id)
  values (current_user_id, target_id)
  on conflict on constraint ub_unique do nothing;

  delete from public.user_follows follows
  where (
      follows.follower_id = current_user_id
      and follows.following_id = target_id
    )
    or (
      follows.follower_id = target_id
      and follows.following_id = current_user_id
    );
end;
$$;

create or replace function public.unblock_user(target_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  delete from public.user_blocks blocks
  where blocks.blocker_id = current_user_id
    and blocks.blocked_id = target_id;
end;
$$;

create or replace function public.list_incoming_friend_requests(
  lim integer default 20,
  cursor_ts timestamptz default null
)
returns table (
  request_id uuid,
  user_id uuid,
  username text,
  display_name text,
  avatar_url text,
  requested_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_lim integer := least(greatest(coalesce(lim, 20), 1), 50);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    select
      follows.id as request_id,
      profile.id as user_id,
      profile.username,
      coalesce(nullif(profile.display_name, ''), profile.username, 'Saker athlete') as display_name,
      profile.avatar_url,
      follows.created_at as requested_at
    from public.user_follows follows
    join public.user_profiles profile
      on profile.id = follows.follower_id
    where follows.following_id = current_user_id
      and follows.status = 'pending'
      and (cursor_ts is null or follows.created_at < cursor_ts)
      and not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_user_id and blocks.blocked_id = follows.follower_id)
           or (blocks.blocker_id = follows.follower_id and blocks.blocked_id = current_user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = follows.follower_id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      )
    order by follows.created_at desc
    limit safe_lim;
end;
$$;

create or replace function public.list_outgoing_friend_requests(
  lim integer default 20,
  cursor_ts timestamptz default null
)
returns table (
  request_id uuid,
  user_id uuid,
  username text,
  display_name text,
  avatar_url text,
  requested_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_lim integer := least(greatest(coalesce(lim, 20), 1), 50);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    select
      follows.id as request_id,
      profile.id as user_id,
      profile.username,
      coalesce(nullif(profile.display_name, ''), profile.username, 'Saker athlete') as display_name,
      profile.avatar_url,
      follows.created_at as requested_at
    from public.user_follows follows
    join public.user_profiles profile
      on profile.id = follows.following_id
    where follows.follower_id = current_user_id
      and follows.status = 'pending'
      and (cursor_ts is null or follows.created_at < cursor_ts)
      and not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_user_id and blocks.blocked_id = follows.following_id)
           or (blocks.blocker_id = follows.following_id and blocks.blocked_id = current_user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = follows.following_id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      )
    order by follows.created_at desc
    limit safe_lim;
end;
$$;

create or replace function public.list_friends(
  lim integer default 50,
  cursor_ts timestamptz default null
)
returns table (
  follow_id uuid,
  user_id uuid,
  username text,
  display_name text,
  avatar_url text,
  is_public boolean,
  friended_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_lim integer := least(greatest(coalesce(lim, 50), 1), 100);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    with friend_edges as (
      select
        follows.id as follow_id,
        case
          when follows.follower_id = current_user_id then follows.following_id
          else follows.follower_id
        end as friend_user_id,
        follows.created_at as friended_at
      from public.user_follows follows
      where follows.status = 'accepted'
        and (
          follows.follower_id = current_user_id
          or follows.following_id = current_user_id
        )
        and (cursor_ts is null or follows.created_at < cursor_ts)
    ),
    distinct_friends as (
      select distinct on (friend_edges.friend_user_id)
        friend_edges.follow_id,
        friend_edges.friend_user_id,
        friend_edges.friended_at
      from friend_edges
      order by friend_edges.friend_user_id, friend_edges.friended_at desc
    )
    select
      friends.follow_id,
      profile.id as user_id,
      profile.username,
      coalesce(nullif(profile.display_name, ''), profile.username, 'Saker athlete') as display_name,
      profile.avatar_url,
      profile.is_public,
      friends.friended_at
    from distinct_friends friends
    join public.user_profiles profile
      on profile.id = friends.friend_user_id
    where not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_user_id and blocks.blocked_id = friends.friend_user_id)
           or (blocks.blocker_id = friends.friend_user_id and blocks.blocked_id = current_user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = friends.friend_user_id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      )
    order by friends.friended_at desc
    limit safe_lim;
end;
$$;

create or replace function public.list_blocked_users(
  lim integer default 20,
  cursor_ts timestamptz default null
)
returns table (
  user_id uuid,
  username text,
  display_name text,
  avatar_url text,
  is_public boolean,
  blocked_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  is_anonymous boolean := coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false);
  safe_lim integer := least(greatest(coalesce(lim, 20), 1), 50);
begin
  if current_user_id is null or is_anonymous then
    raise exception 'authentication required' using errcode = '28000';
  end if;

  return query
    select
      profile.id as user_id,
      profile.username,
      coalesce(nullif(profile.display_name, ''), profile.username, 'Saker athlete') as display_name,
      profile.avatar_url,
      profile.is_public,
      blocks.created_at as blocked_at
    from public.user_blocks blocks
    join public.user_profiles profile
      on profile.id = blocks.blocked_id
    where blocks.blocker_id = current_user_id
      and (cursor_ts is null or blocks.created_at < cursor_ts)
    order by blocks.created_at desc
    limit safe_lim;
end;
$$;

revoke all on function public.saker_are_friends(uuid, uuid) from public, anon;
grant execute on function public.saker_are_friends(uuid, uuid) to authenticated, service_role;

revoke all on function public.search_friend_candidates(text) from public, anon;
grant execute on function public.search_friend_candidates(text) to authenticated, service_role;

revoke all on function public.send_friend_request(uuid) from public, anon;
grant execute on function public.send_friend_request(uuid) to authenticated, service_role;

revoke all on function public.accept_friend_request(uuid) from public, anon;
grant execute on function public.accept_friend_request(uuid) to authenticated, service_role;

revoke all on function public.decline_friend_request(uuid) from public, anon;
grant execute on function public.decline_friend_request(uuid) to authenticated, service_role;

revoke all on function public.cancel_friend_request(uuid) from public, anon;
grant execute on function public.cancel_friend_request(uuid) to authenticated, service_role;

revoke all on function public.remove_friend(uuid) from public, anon;
grant execute on function public.remove_friend(uuid) to authenticated, service_role;

revoke all on function public.block_user(uuid) from public, anon;
grant execute on function public.block_user(uuid) to authenticated, service_role;

revoke all on function public.unblock_user(uuid) from public, anon;
grant execute on function public.unblock_user(uuid) to authenticated, service_role;

revoke all on function public.list_incoming_friend_requests(integer, timestamptz) from public, anon;
grant execute on function public.list_incoming_friend_requests(integer, timestamptz) to authenticated, service_role;

revoke all on function public.list_outgoing_friend_requests(integer, timestamptz) from public, anon;
grant execute on function public.list_outgoing_friend_requests(integer, timestamptz) to authenticated, service_role;

revoke all on function public.list_friends(integer, timestamptz) from public, anon;
grant execute on function public.list_friends(integer, timestamptz) to authenticated, service_role;

revoke all on function public.list_blocked_users(integer, timestamptz) from public, anon;
grant execute on function public.list_blocked_users(integer, timestamptz) to authenticated, service_role;

commit;
