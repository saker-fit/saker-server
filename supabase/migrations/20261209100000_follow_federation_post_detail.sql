-- Following people on other Saker servers: open a post from another server
-- in full, the same way a post from this server opens. Safe to run more than
-- once. Needs 20261208100000_follow_federation.sql.
--
-- With Alice on server A following Bob on server B:
--   1. Alice taps one of Bob's posts. Her app asks A's Saker API for it.
--   2. A's API checks that Alice follows Bob and already has that post
--      (saker_fed.api_viewer_post), then asks B for it with the follow's
--      token (POST /api/v1/follow-federation/post).
--   3. B answers with saker_fed.api_post: the post exactly as Alice's
--      stand-in follower account may see it through get_post_detail, every
--      comment that account may see, and short-lived picture links.
-- Nothing here writes anything. Comments and likes still go through
-- federation_add_comment and federation_set_like.

-- ── On the followed side (server B) ────────────────────────────────────────

create or replace function saker_fed.api_post(p_token text, p_post_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  follower saker_fed.followers;
  detail jsonb;
begin
  select * into follower from saker_fed.followers f
   where f.token = p_token and f.shadow_user_id is not null
     and saker_fed.open_to(f.origin);
  if not found or p_post_id is null or not exists (
    select 1 from public.user_posts p
     where p.id = p_post_id and p.user_id = follower.target_user_id
  ) or not exists (
    select 1 from public.user_follows uf
     where uf.follower_id = follower.shadow_user_id
       and uf.following_id = follower.target_user_id
       and uf.status = 'accepted'
  ) then
    return jsonb_build_object('ok', false);
  end if;

  perform saker_fed.act_as(follower.shadow_user_id);
  -- The same privacy rules as for a follower on this server.
  detail := public.get_post_detail(p_post_id);
  if detail is null then
    return jsonb_build_object('ok', false);
  end if;

  return jsonb_build_object(
    'ok', true,
    'post', (detail
              - 'author_id' - 'author_avatar_url' - 'image_url' - 'raw_image_refs'
              - 'image_urls')
            || jsonb_build_object(
                 'image_urls', coalesce((
                   select jsonb_agg(link order by n)
                     from jsonb_array_elements_text(
                            case when jsonb_typeof(detail -> 'image_urls') = 'array'
                                 then detail -> 'image_urls' else '[]'::jsonb end
                          ) with ordinality as ref (value, n),
                          lateral saker_fed.signed_picture(follower.target_user_id, ref.value) as link
                    where link is not null and n <= 10
                 ), '[]'::jsonb)
               ),
    'comments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id,
               'parent_comment_id', c.parent_comment_id,
               'author', coalesce(
                 (select rp.username || '@' || regexp_replace(rp.origin, '^https?://', '')
                    from saker_fed.remote_people rp where rp.shadow_user_id = c.user_id),
                 -- A local name can never contain "@", so it cannot pass for
                 -- someone on another server.
                 c.username, 'Someone'),
               'display_name', case
                 when exists (select 1 from saker_fed.remote_people rp
                               where rp.shadow_user_id = c.user_id) then null
                 else left(c.display_name, 80) end,
               'body', left(c.body, 1000),
               'created_at', c.created_at,
               'like_count', c.like_count,
               'mine', c.user_id = follower.shadow_user_id
             ) order by c.created_at)
        from (
          select * from public.get_post_comments(p_post_id) pc
           order by pc.created_at limit 200
        ) c
    ), '[]'::jsonb)
  );
end
$$;

-- ── On the following side (server A) ───────────────────────────────────────

-- Where to ask for one post this person was sent: the follow's token and the
-- other server's address, or null when this person does not follow that
-- account or has no such post from it. p_user comes from the Saker API, which
-- has checked the person's sign-in.
create or replace function saker_fed.api_viewer_post(
  p_user uuid,
  p_account_id uuid,
  p_post_id uuid
)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('token', f.token, 'origin', a.origin)
    from saker_fed.following f
    join saker_fed.accounts a on a.id = f.account_id
    join saker_fed.posts p on p.following_id = f.id and p.remote_post_id = p_post_id
   where f.user_id = p_user
     and f.account_id = p_account_id
     and f.status = 'accepted'
     and saker_fed.open_to(a.origin)
$$;

-- This person's own comments on that post that are still on their way, so
-- the full post can show them at once.
create or replace function saker_fed.api_viewer_pending_comments(
  p_user uuid,
  p_account_id uuid,
  p_post_id uuid
)
returns table (id uuid, body text, created_at timestamptz, state text)
language sql stable security definer set search_path = '' as $$
  select o.id, o.body, o.created_at,
         case o.status when 'refused' then 'refused' else 'sending' end
    from saker_fed.following f
    join saker_fed.comment_outbox o
      on o.following_id = f.id and o.remote_post_id = p_post_id
   where f.user_id = p_user
     and f.account_id = p_account_id
     and f.status = 'accepted'
   order by o.created_at
$$;

-- ── Who may call what ──────────────────────────────────────────────────────

revoke all on function
  saker_fed.api_post(text, uuid),
  saker_fed.api_viewer_post(uuid, uuid, uuid),
  saker_fed.api_viewer_pending_comments(uuid, uuid, uuid)
from public, anon, authenticated;

grant execute on function
  saker_fed.api_post(text, uuid),
  saker_fed.api_viewer_post(uuid, uuid, uuid),
  saker_fed.api_viewer_pending_comments(uuid, uuid, uuid)
to saker_semantic;
