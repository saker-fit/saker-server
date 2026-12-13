create schema if not exists private;

revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

revoke all on function private.set_user_privacy_settings_updated_at()
  from public, anon, authenticated;

create or replace function private.list_app_hub_friend_presence()
returns table (
  friend_user_id uuid,
  display_name text,
  username text,
  avatar_url text,
  room_code text,
  room_name text,
  world_id text,
  room_mode text,
  room_access text,
  device_role text,
  visible_since timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with current_account as (
    select
      (select auth.uid()) as user_id,
      coalesce(nullif(auth.jwt()->>'is_anonymous', '')::boolean, false) as is_anonymous
  ),
  viewer_presence_enabled as (
    select settings.user_id
    from public.user_privacy_settings settings
    join current_account on current_account.user_id = settings.user_id
    where settings.arena_presence_visible is true
  ),
  accepted_friends as (
    select distinct
      case
        when follows.follower_id = current_account.user_id then follows.following_id
        else follows.follower_id
      end as friend_user_id
    from public.user_follows follows
    cross join current_account
    join viewer_presence_enabled on true
    where current_account.user_id is not null
      and current_account.is_anonymous is false
      and follows.status = 'accepted'
      and (
        follows.follower_id = current_account.user_id
        or follows.following_id = current_account.user_id
      )
  ),
  active_presence as (
    select distinct on (friends.friend_user_id)
      friends.friend_user_id,
      profile.display_name,
      profile.username,
      profile.avatar_url,
      room.room_code,
      room.name as room_name,
      room.world_id,
      room.room_mode,
      case
        when room.visibility = 'public' and room.room_mode = 'public_room' then 'public'
        when room.visibility = 'private' and room.room_mode = 'private_room' then 'friends'
        else 'code'
      end as room_access,
      participant.device_role,
      participant.joined_at as visible_since,
      coalesce(participant.last_seen_at, participant.joined_at) as last_seen_at
    from accepted_friends friends
    cross join current_account
    join public.user_privacy_settings friend_settings
      on friend_settings.user_id = friends.friend_user_id
      and friend_settings.arena_presence_visible is true
    join public.arena_room_participants participant
      on participant.user_id = friends.friend_user_id
      and participant.connection_status = 'active'
      and coalesce(participant.last_seen_at, participant.joined_at) >= now() - interval '2 minutes'
    join public.arena_rooms room
      on room.id = participant.room_id
      and room.status = 'active'
    join public.user_profiles profile
      on profile.id = friends.friend_user_id
    where (
        (
          room.visibility = 'public'
          and room.room_mode = 'public_room'
        )
        or (
          room.visibility = 'private'
          and room.room_mode = 'private_room'
          and room.owner_user_id is not null
          and exists (
            select 1
            from public.user_follows owner_follows
            where owner_follows.status = 'accepted'
              and (
                (
                  owner_follows.follower_id = current_account.user_id
                  and owner_follows.following_id = room.owner_user_id
                )
                or (
                  owner_follows.following_id = current_account.user_id
                  and owner_follows.follower_id = room.owner_user_id
                )
              )
          )
        )
      )
      and not exists (
        select 1
        from public.user_blocks blocks
        where (blocks.blocker_id = current_account.user_id and blocks.blocked_id = friends.friend_user_id)
           or (blocks.blocker_id = friends.friend_user_id and blocks.blocked_id = current_account.user_id)
      )
      and not exists (
        select 1
        from public.social_account_moderation moderation
        where moderation.user_id = friends.friend_user_id
          and moderation.is_suspended is true
          and moderation.lifted_at is null
      )
    order by friends.friend_user_id, coalesce(participant.last_seen_at, participant.joined_at) desc
  )
  select
    active_presence.friend_user_id,
    active_presence.display_name,
    active_presence.username,
    active_presence.avatar_url,
    active_presence.room_code,
    active_presence.room_name,
    active_presence.world_id,
    active_presence.room_mode,
    active_presence.room_access,
    active_presence.device_role,
    active_presence.visible_since
  from active_presence
  order by active_presence.last_seen_at desc
  limit 8;
$$;

create or replace function public.list_app_hub_friend_presence()
returns table (
  friend_user_id uuid,
  display_name text,
  username text,
  avatar_url text,
  room_code text,
  room_name text,
  world_id text,
  room_mode text,
  room_access text,
  device_role text,
  visible_since timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select *
  from private.list_app_hub_friend_presence();
$$;

revoke all on function private.list_app_hub_friend_presence()
  from public, anon, authenticated;
grant execute on function private.list_app_hub_friend_presence() to authenticated;

revoke all on function public.list_app_hub_friend_presence()
  from public, anon;
grant execute on function public.list_app_hub_friend_presence() to authenticated;
