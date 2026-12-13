begin;

comment on column public.user_privacy_settings.allow_friend_search_by_handle is
  'Opt-in: allow exact @handle friend search. Defaults false; no wildcard, UUID, or email search.';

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
        profile.avatar_url
      from public.user_profiles profile
      join public.user_privacy_settings privacy
        on privacy.user_id = profile.id
        and privacy.allow_friend_search_by_handle is true
      where profile.id <> current_user_id
        and lower(profile.username) = normalized_query
      limit 1
    )
    select
      candidate.id as user_id,
      coalesce(nullif(candidate.display_name, ''), candidate.username, 'Saker athlete') as display_name,
      candidate.username as handle,
      candidate.avatar_url,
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

revoke all on function public.search_friend_candidates(text) from public, anon;
grant execute on function public.search_friend_candidates(text) to authenticated, service_role;

commit;
