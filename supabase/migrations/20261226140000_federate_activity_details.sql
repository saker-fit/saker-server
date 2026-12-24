-- Forward only: a run's map, splits, graphs and laps for followers on other servers.
--
-- A follower on another server already gets an activity post in full through saker_fed.api_post
-- (20261209100000, Garmin check added in 20261220100000). This adds what a follower on this server
-- also sees under the post, as an 'activity' object next to 'post' and 'comments':
--   details   public.get_post_activity_details as the follower's stand-in account: the same
--             sharing rules (heart rate, run records) as for a follower here, and no coordinates.
--             Samples are thinned to at most 2,000 per series, enough for splits and graphs.
--   route     public.get_post_route as the stand-in: only the stretch stored with the post's map
--             picture. The app trims the hidden start and end before it stores that stretch, so
--             they stay hidden on every server.
-- Neither carries 'source' or 'device_name': those only ever credit Garmin, and nothing from
-- Garmin goes to another server (Garmin developer agreement 4.1). A post with any Garmin data is
-- still refused outright, and samples Garmin supplied are never sent even if that check changes.
-- Routes and samples come from Apple Health, Health Connect and runs recorded in Saker.
--
-- Older servers send no 'activity' and older app builds ignore it, so both sides keep working.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- Every k-th sample of each series (and always the last), so at most p_max remain.
CREATE FUNCTION private.saker_thin_streams(p_streams jsonb, p_max integer)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $function$
  SELECT COALESCE(jsonb_object_agg(k.key, (
           SELECT COALESCE(jsonb_agg(e.v ORDER BY e.i), '[]'::jsonb)
             FROM jsonb_array_elements(k.value) WITH ORDINALITY AS e(v, i)
            WHERE (e.i - 1) % GREATEST(1, ceil(jsonb_array_length(k.value)::numeric / p_max)::integer) = 0
               OR e.i = jsonb_array_length(k.value))), '{}'::jsonb)
    FROM jsonb_each(CASE WHEN jsonb_typeof(p_streams) = 'object' THEN p_streams ELSE '{}'::jsonb END) AS k
   WHERE jsonb_typeof(k.value) = 'array';
$function$;

REVOKE ALL ON FUNCTION private.saker_thin_streams(jsonb, integer)
  FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- Re-created from 20261220100000_garmin_connect.sql with only the 'activity' object added.
create or replace function saker_fed.api_post(p_token text, p_post_id uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  follower saker_fed.followers;
  detail jsonb;
  activity jsonb;
  details jsonb;
  route jsonb;
begin
  select * into follower from saker_fed.followers f
   where f.token = p_token and f.shadow_user_id is not null
     and saker_fed.open_to(f.origin);
  if not found or p_post_id is null or not exists (
    select 1 from public.user_posts p
     where p.id = p_post_id and p.user_id = follower.target_user_id
  ) or private.saker_post_has_garmin_data(p_post_id)
    or not exists (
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

  -- The map and the numbers under an activity post ('saker' marks what is new here).
  if detail ->> 'post_type' = 'activity' and not exists (
    select 1 from public.user_posts p
      join public.health_activity_streams s on s.activity_id = p.activity_id and s.user_id = p.user_id
     where p.id = p_post_id and s.source = 'garmin'
  ) then
    details := public.get_post_activity_details(p_post_id);
    route := public.get_post_route(p_post_id);
    activity := jsonb_strip_nulls(jsonb_build_object(
      'details', case when jsonb_typeof(details) = 'object' then
        (details - 'source' - 'device_name' - 'streams')
        || jsonb_build_object('streams', private.saker_thin_streams(details -> 'streams', 2000))
      end,
      'route', case when jsonb_typeof(route) = 'object'
                     and jsonb_typeof(route -> 'segments') = 'array' then
        jsonb_build_object('style', route -> 'style', 'segments', route -> 'segments')
      end));
    if activity = '{}'::jsonb then
      activity := null;
    end if;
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
  ) || case when activity is null then '{}'::jsonb
          else jsonb_build_object('activity', activity) end;
end
$$;

COMMIT;
