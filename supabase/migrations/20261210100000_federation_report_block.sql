-- Report and block for posts and people on other Saker servers.
-- Safe to run more than once.
--
-- Apple's guideline 1.2 asks every app with user content for a way to report
-- objectionable content and to block abusive users. Posts from people on
-- other servers (20261208100000_follow_federation.sql) had neither: they
-- could only be unfollowed. This adds both, on the following side (server A),
-- where the person reading the post is:
--
--   * federation_report(...)  files a report about a post, or a comment on
--     it, from someone this person follows on another server. It is kept in
--     saker_fed.reports for this server's moderators and sends the same
--     e-mail notice as a report on this server (private.notify_content_report
--     reads only id, target_type, target_id, reason, reporter_user_id and
--     created_at, which this table has under the same names).
--   * federation_block(handle) hides that person everywhere this person sees
--     posts from other servers: it ends any follow, refuses a new one, hides
--     their comments, and, when they also follow this person from their own
--     server (a stand-in account here), blocks that stand-in account with the
--     normal block, which removes the follow. The block is also checked
--     whenever that person asks to follow from their server again, so a
--     stand-in that was cleaned up cannot come back. A handle on this server
--     (someone from here commenting on a post over there) is blocked with the
--     normal block.
--   * federation_unblock(handle) and federation_blocked() for the Privacy
--     settings list.
--   * admin_federation_reports() and admin_resolve_federation_report(...) for
--     the website's /ops area (service role only). Resolving can refuse the
--     whole server, through the existing saker_fed.blocked_origins.
--
-- A person on another server is named by their handle, name@server, kept as
-- (origin, username). Blocks do not point at saker_fed.accounts, because that
-- row is cleaned up a day after the last follow ends.

set lock_timeout = '5s';

-- ── Tables ─────────────────────────────────────────────────────────────────

create table if not exists saker_fed.blocked_people (
  user_id uuid not null references auth.users (id) on delete cascade,
  origin text not null check (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  username text not null check (username ~ '^[a-z0-9_]{3,24}$'),
  created_at timestamptz not null default now(),
  primary key (user_id, origin, username)
);
alter table saker_fed.blocked_people enable row level security;

-- Column names id, target_type, target_id, reason, reporter_user_id and
-- created_at match public.content_reports, so the same e-mail trigger works.
create table if not exists saker_fed.reports (
  id uuid primary key default gen_random_uuid(),
  -- Kept without the reporter when the reporter deletes their account.
  reporter_user_id uuid references auth.users (id) on delete set null,
  target_type text not null check (target_type in ('remote_post', 'remote_comment')),
  -- The post's id on the other server.
  target_id uuid not null,
  -- The comment's id on the other server, for a comment.
  remote_comment_id text check (remote_comment_id is null or char_length(remote_comment_id) <= 64),
  -- Who wrote what was reported, as name@server.
  origin text not null check (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  username text not null check (char_length(username) between 1 and 120),
  reason text not null,
  reporter_note text check (reporter_note is null or char_length(reporter_note) <= 1000),
  -- What the reporter saw: caption and title of the post, or the comment.
  snapshot jsonb not null default '{}'::jsonb check (octet_length(snapshot::text) <= 8192),
  status text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  resolution text check (resolution is null or char_length(resolution) <= 1000),
  server_blocked boolean not null default false,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);
alter table saker_fed.reports enable row level security;
create index if not exists reports_status_idx on saker_fed.reports (status, created_at desc);
create index if not exists reports_reporter_idx on saker_fed.reports (reporter_user_id, created_at desc);
create unique index if not exists reports_open_once_idx
  on saker_fed.reports (reporter_user_id, target_id, coalesce(remote_comment_id, ''))
  where status = 'open';

drop trigger if exists trg_federation_reports_notify_email on saker_fed.reports;
create trigger trg_federation_reports_notify_email
  after insert on saker_fed.reports
  for each row
  execute function private.notify_content_report();

-- ── Helpers ────────────────────────────────────────────────────────────────

-- name@server to (origin, username), with the same rules federation_follow
-- uses; null when the handle is not one.
create or replace function saker_fed.parse_handle(p_handle text)
returns table (origin text, username text)
language plpgsql stable set search_path = '' as $$
declare
  handle text := regexp_replace(lower(btrim(coalesce(p_handle, ''))), '^@', '');
  parts text[];
  remote_origin text;
begin
  parts := regexp_match(handle, '^([a-z0-9_]{3,24})@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+(:[0-9]{1,5})?)$');
  if parts is null then return; end if;
  remote_origin := case
    when coalesce(saker_fed.here(), '') like 'http://%' then 'http://' || parts[2]
    else 'https://' || parts[2]
  end;
  if not saker_fed.valid_origin(remote_origin) then return; end if;
  origin := remote_origin;
  username := parts[1];
  return next;
end
$$;

create or replace function saker_fed.is_blocked(p_user uuid, p_origin text, p_username text)
returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from saker_fed.blocked_people b
     where b.user_id = p_user and b.origin = p_origin and b.username = p_username)
$$;

-- Whether p_user hides (origin, username): blocked on another server, or,
-- for someone on this server, blocked with the normal block.
create or replace function saker_fed.hides(p_user uuid, p_origin text, p_username text)
returns boolean
language sql stable set search_path = '' as $$
  select saker_fed.is_blocked(p_user, p_origin, p_username)
      or (p_origin = saker_fed.here()
          and exists (
            select 1 from public.user_blocks ub
              join public.user_profiles up on up.id = ub.blocked_id
             where ub.blocker_id = p_user and up.username = p_username))
$$;

-- A comment author as the other server wrote it: "name" for someone on that
-- server, "name@server" for someone elsewhere. Gives (origin, username) or
-- nothing when it cannot be read.
create or replace function saker_fed.comment_author(p_author text, p_post_origin text)
returns table (origin text, username text)
language plpgsql stable set search_path = '' as $$
declare
  text_in text := lower(btrim(coalesce(p_author, '')));
begin
  if text_in ~ '^[a-z0-9_]{3,24}$' then
    origin := p_post_origin;
    username := text_in;
    return next;
    return;
  end if;
  return query select h.origin, h.username from saker_fed.parse_handle(text_in) h;
end
$$;

-- ── For people on this server ──────────────────────────────────────────────

create or replace function public.federation_block(p_handle text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  who record;
  shadow uuid;
begin
  if caller is null then raise exception 'Not authenticated'; end if;
  select h.origin, h.username into who from saker_fed.parse_handle(p_handle) h;
  if who.origin is null then
    raise exception 'Write the person as name@their.server' using errcode = '22023';
  end if;
  if who.origin = saker_fed.here() then
    -- Someone from this server, seen in comments on a post over there.
    select up.id into shadow from public.user_profiles up where up.username = who.username;
    if shadow is null or shadow = caller then
      raise exception 'Person not found' using errcode = 'P0002';
    end if;
    perform public.block_user(shadow);
    return jsonb_build_object('handle', who.username || '@' || regexp_replace(who.origin, '^https?://', ''),
                              'blocked', true, 'local', true);
  end if;
  if (select count(*) from saker_fed.blocked_people b where b.user_id = caller) >= 2000 then
    raise exception 'You have blocked the most people one account can.' using errcode = '54000';
  end if;

  insert into saker_fed.blocked_people (user_id, origin, username)
  values (caller, who.origin, who.username)
  on conflict do nothing;

  -- End any follow of them, as federation_unfollow does.
  delete from saker_fed.posts p
   using saker_fed.following f, saker_fed.accounts a
   where p.following_id = f.id and f.account_id = a.id
     and f.user_id = caller and a.origin = who.origin and a.username = who.username;
  delete from saker_fed.following f
   using saker_fed.accounts a
   where f.account_id = a.id and f.user_id = caller and f.status = 'requesting'
     and a.origin = who.origin and a.username = who.username;
  update saker_fed.following f
     set status = 'leaving', attempts = 0, checked_at = null
    from saker_fed.accounts a
   where f.account_id = a.id and f.user_id = caller
     and a.origin = who.origin and a.username = who.username;
  delete from saker_fed.reactions r
   using saker_fed.following f, saker_fed.accounts a
   where r.following_id = f.id and f.account_id = a.id and f.user_id = caller
     and a.origin = who.origin and a.username = who.username and not r.synced;

  -- A follow request from them that is still being checked.
  delete from saker_fed.follow_requests r
   where r.target_user_id = caller and r.origin = who.origin and r.username = who.username;

  -- If they follow this person from their own server, they have a stand-in
  -- account here: block it the normal way, which also removes that follow.
  select rp.shadow_user_id into shadow
    from saker_fed.remote_people rp
   where rp.origin = who.origin and rp.username = who.username;
  if shadow is not null then
    perform public.block_user(shadow);
  end if;

  return jsonb_build_object(
    'handle', who.username || '@' || regexp_replace(who.origin, '^https?://', ''),
    'blocked', true
  );
end
$$;

create or replace function public.federation_unblock(p_handle text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  who record;
  shadow uuid;
begin
  if caller is null then raise exception 'Not authenticated'; end if;
  select h.origin, h.username into who from saker_fed.parse_handle(p_handle) h;
  if who.origin is null then return; end if;
  if who.origin = saker_fed.here() then
    select up.id into shadow from public.user_profiles up where up.username = who.username;
    if shadow is not null
       and exists (select 1 from public.user_blocks ub
                    where ub.blocker_id = caller and ub.blocked_id = shadow) then
      perform public.unblock_user(shadow);
    end if;
    return;
  end if;
  delete from saker_fed.blocked_people b
   where b.user_id = caller and b.origin = who.origin and b.username = who.username;
  select rp.shadow_user_id into shadow
    from saker_fed.remote_people rp
   where rp.origin = who.origin and rp.username = who.username;
  if shadow is not null
     and exists (select 1 from public.user_blocks ub
                  where ub.blocker_id = caller and ub.blocked_id = shadow) then
    perform public.unblock_user(shadow);
  end if;
end
$$;

create or replace function public.federation_blocked()
returns table (handle text, username text, server text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select b.username || '@' || regexp_replace(b.origin, '^https?://', ''),
         b.username,
         regexp_replace(b.origin, '^https?://', ''),
         b.created_at
    from saker_fed.blocked_people b
   where b.user_id = auth.uid()
   order by b.created_at desc
$$;

-- Report a post from someone this person follows on another server, or a
-- comment on it. The post must be one this person was sent. For a comment the
-- app passes what it showed (author and text), since full posts are fetched
-- live and only the newest comments are stored here; the snapshot says so.
create or replace function public.federation_report(
  p_account_id uuid,
  p_post_id uuid,
  p_reason text,
  p_note text default null,
  p_comment_id text default null,
  p_comment_author text default null,
  p_comment_body text default null
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  reason text := public._normalize_content_report_reason(p_reason);
  note text := public._normalize_content_report_note(p_note);
  comment_id text := nullif(btrim(coalesce(p_comment_id, '')), '');
  acc_id uuid;
  acc_origin text;
  acc_username text;
  card jsonb;
  stored_comment jsonb;
  author_origin text;
  author_name text;
  snap jsonb;
  existing uuid;
  new_id uuid;
begin
  if caller is null then raise exception 'Not authenticated'; end if;
  if p_account_id is null or p_post_id is null then
    raise exception 'Report target is required' using errcode = '22023';
  end if;
  if comment_id is not null and char_length(comment_id) > 64 then
    raise exception 'Report target is required' using errcode = '22023';
  end if;

  select a.id, a.origin, a.username, p.card
    into acc_id, acc_origin, acc_username, card
    from saker_fed.following f
    join saker_fed.accounts a on a.id = f.account_id
    join saker_fed.posts p on p.following_id = f.id and p.remote_post_id = p_post_id
   where f.user_id = caller and f.account_id = p_account_id
   limit 1;
  if acc_id is null then
    raise exception 'Post not found or not visible' using errcode = 'P0002';
  end if;

  select r.id into existing
    from saker_fed.reports r
   where r.reporter_user_id = caller and r.target_id = p_post_id
     and coalesce(r.remote_comment_id, '') = coalesce(comment_id, '')
     and r.status = 'open'
   limit 1;
  if existing is not null then
    return jsonb_build_object('report_id', existing, 'status', 'open',
                              'created', false, 'already_reported', true);
  end if;

  -- The same limits as reports on this server, counted across both kinds.
  if (select count(*) from saker_fed.reports r
       where r.reporter_user_id = caller and r.created_at >= now() - interval '1 day')
     + (select count(*) from public.content_reports cr
         where cr.reporter_user_id = caller and cr.created_at >= now() - interval '1 day')
     >= 20 then
    raise exception 'Daily report limit reached';
  end if;
  if (select count(*) from saker_fed.reports r
       where r.reporter_user_id = caller and r.created_at >= now() - interval '10 minutes')
     + (select count(*) from public.content_reports cr
         where cr.reporter_user_id = caller and cr.created_at >= now() - interval '10 minutes')
     >= 5 then
    raise exception 'Too many reports submitted in a short period';
  end if;

  if comment_id is null then
    author_origin := acc_origin;
    author_name := acc_username;
    snap := jsonb_build_object(
      'post_date', card ->> 'post_date',
      'post_type', card ->> 'post_type',
      'title', left(coalesce(card ->> 'title', ''), 200),
      'caption', left(coalesce(card ->> 'caption', ''), 280),
      'image_urls', coalesce(card -> 'image_urls', '[]'::jsonb)
    );
  else
    select c into stored_comment
      from jsonb_array_elements(coalesce(card -> 'comments', '[]'::jsonb)) c
     where c ->> 'id' = comment_id
     limit 1;
    select ca.origin, ca.username into author_origin, author_name
      from saker_fed.comment_author(
             coalesce(stored_comment ->> 'author', p_comment_author), acc_origin) ca;
    if author_origin is null then
      -- Unreadable author: keep what was shown, under the post's server.
      author_origin := acc_origin;
      author_name := left(coalesce(stored_comment ->> 'author', p_comment_author, 'unknown'), 120);
    end if;
    snap := jsonb_build_object(
      'post_date', card ->> 'post_date',
      'post_caption', left(coalesce(card ->> 'caption', ''), 280),
      'comment_body', left(coalesce(stored_comment ->> 'body', p_comment_body, ''), 1000),
      'comment_from', case when stored_comment is null then 'reporter' else 'stored' end
    );
  end if;

  insert into saker_fed.reports (
    reporter_user_id, target_type, target_id, remote_comment_id,
    origin, username, reason, reporter_note, snapshot
  )
  values (
    caller,
    case when comment_id is null then 'remote_post' else 'remote_comment' end,
    p_post_id, comment_id, author_origin, author_name, reason, note, snap
  )
  returning id into new_id;

  return jsonb_build_object('report_id', new_id, 'status', 'open',
                            'created', true, 'already_reported', false);
end
$$;

-- Hide the posts of people this person blocked (in case a follow is still on
-- its way out) and leave everything else as it was.
create or replace function public.federation_feed(
  lim integer default 20,
  before_date date default null
)
returns setof jsonb
language sql stable security definer set search_path = '' as $$
  select p.card
         || jsonb_build_object(
              'author_id', a.id,
              'author_username', a.username,
              'author_display_name', coalesce(a.display_name, a.username),
              'author_avatar_url', null,
              'author_server', regexp_replace(a.origin, '^https?://', ''),
              -- A like not yet delivered shows at once.
              'liked_by_me', coalesce(r.liked, (p.card ->> 'liked_by_me')::boolean, false),
              'like_count', greatest(0, coalesce((p.card ->> 'like_count')::integer, 0)
                + case
                    when r.liked is null then 0
                    when r.liked and not coalesce((p.card ->> 'liked_by_me')::boolean, false) then 1
                    when not r.liked and coalesce((p.card ->> 'liked_by_me')::boolean, false) then -1
                    else 0
                  end)
            ) - 'comments'
    from saker_fed.following f
    join saker_fed.accounts a on a.id = f.account_id
    join saker_fed.posts p on p.following_id = f.id
    left join saker_fed.reactions r
      on r.following_id = f.id and r.remote_post_id = p.remote_post_id and not r.synced
   where f.user_id = auth.uid()
     and f.status = 'accepted'
     and not saker_fed.is_blocked(auth.uid(), a.origin, a.username)
     and (before_date is null or p.post_date < before_date)
   order by p.post_date desc, p.position, p.remote_post_id
   limit least(greatest(coalesce(lim, 20), 1), 50)
$$;

-- Comments from blocked people are left out.
create or replace function public.federation_post_comments(
  p_account_id uuid,
  p_post_id uuid
)
returns table (
  id text,
  author text,
  body text,
  created_at timestamptz,
  mine boolean,
  state text
)
language sql stable security definer set search_path = '' as $$
  with post as (
    select f.id as following_id, p.card, a.origin
      from saker_fed.following f
      join saker_fed.accounts a on a.id = f.account_id
      join saker_fed.posts p on p.following_id = f.id and p.remote_post_id = p_post_id
     where f.user_id = auth.uid() and f.account_id = p_account_id and f.status = 'accepted'
  )
  select c ->> 'id', c ->> 'author', c ->> 'body',
         saker_fed.safe_time(c ->> 'created_at'), coalesce((c ->> 'mine')::boolean, false), 'sent'
    from post, jsonb_array_elements(coalesce(post.card -> 'comments', '[]'::jsonb)) c
   where not exists (
     select 1 from saker_fed.comment_author(c ->> 'author', post.origin) ca
      where saker_fed.hides(auth.uid(), ca.origin, ca.username))
  union all
  select o.id::text, 'You', o.body, o.created_at, true,
         case o.status when 'refused' then 'refused' else 'sending' end
    from post
    join saker_fed.comment_outbox o
      on o.following_id = post.following_id and o.remote_post_id = p_post_id
   order by 4
$$;

-- A blocked person cannot be followed until they are unblocked. The check
-- runs before federation_follow's own work, in a trigger, so that function
-- stays as it is.
create or replace function saker_fed.refuse_blocked_follow() returns trigger
language plpgsql set search_path = '' as $$
declare
  who saker_fed.accounts;
begin
  if new.status <> 'requesting' then return new; end if;
  select * into who from saker_fed.accounts a where a.id = new.account_id;
  if who.id is not null and saker_fed.is_blocked(new.user_id, who.origin, who.username) then
    raise exception 'You blocked this person. Unblock them in Settings > Privacy first.'
      using errcode = '42501';
  end if;
  return new;
end
$$;

drop trigger if exists following_refuse_blocked on saker_fed.following;
create trigger following_refuse_blocked
  before insert or update of status on saker_fed.following
  for each row execute function saker_fed.refuse_blocked_follow();

-- Handles whose comments this person does not see on posts from other
-- servers: people blocked over there, and people from this server blocked
-- with the normal block (they appear as name@this.server). The app leaves
-- these out of comments it fetches live from the other server.
create or replace function public.federation_hidden_authors()
returns setof text
language sql stable security definer set search_path = '' as $$
  select b.username || '@' || regexp_replace(b.origin, '^https?://', '')
    from saker_fed.blocked_people b
   where b.user_id = auth.uid()
  union
  select up.username || '@' || regexp_replace(saker_fed.here(), '^https?://', '')
    from public.user_blocks ub
    join public.user_profiles up on up.id = ub.blocked_id
   where ub.blocker_id = auth.uid()
     and up.username is not null
     and saker_fed.here() is not null
$$;

-- Someone this person blocked cannot follow them from their own server:
-- their request is dropped (the other server is told nothing, as for any
-- refused request), and a request that was waiting when the block was made
-- cannot become a follow.
create or replace function saker_fed.refuse_blocked_request() returns trigger
language plpgsql set search_path = '' as $$
begin
  if saker_fed.is_blocked(new.target_user_id, new.origin, new.username) then
    return null;
  end if;
  return new;
end
$$;

drop trigger if exists follow_requests_refuse_blocked on saker_fed.follow_requests;
create trigger follow_requests_refuse_blocked
  before insert on saker_fed.follow_requests
  for each row execute function saker_fed.refuse_blocked_request();

create or replace function saker_fed.refuse_blocked_follower() returns trigger
language plpgsql set search_path = '' as $$
begin
  if saker_fed.is_blocked(new.target_user_id, new.origin, new.username) then
    raise exception 'blocked' using errcode = '42501';
  end if;
  return new;
end
$$;

drop trigger if exists followers_refuse_blocked on saker_fed.followers;
create trigger followers_refuse_blocked
  before insert or update on saker_fed.followers
  for each row execute function saker_fed.refuse_blocked_follower();

-- ── For this server's moderators (the website's /ops area, service role) ───

create or replace function public.admin_federation_reports(
  p_status text default 'open',
  p_limit integer default 100
)
returns table (
  id uuid,
  target_type text,
  target_id uuid,
  remote_comment_id text,
  handle text,
  server text,
  reason text,
  reporter_user_id uuid,
  reporter_note text,
  snapshot jsonb,
  status text,
  resolution text,
  server_blocked boolean,
  resolved_at timestamptz,
  created_at timestamptz,
  open_reports_for_server bigint
)
language sql stable security definer set search_path = '' as $$
  select r.id, r.target_type, r.target_id, r.remote_comment_id,
         r.username || '@' || regexp_replace(r.origin, '^https?://', ''),
         regexp_replace(r.origin, '^https?://', ''),
         r.reason, r.reporter_user_id, r.reporter_note, r.snapshot, r.status,
         r.resolution, r.server_blocked, r.resolved_at, r.created_at,
         (select count(*) from saker_fed.reports o
           where o.origin = r.origin and o.status = 'open')
    from saker_fed.reports r
   where p_status is null or p_status = 'all' or r.status = p_status
   order by r.created_at desc
   limit least(greatest(coalesce(p_limit, 100), 1), 500)
$$;

-- Close a report. p_action: 'resolve' (acted on, for example after telling
-- the other server's operator), 'dismiss' (nothing wrong) or 'block_server'
-- (refuse that whole server from now on: every follow of anyone there ends
-- on the next worker pass, and its requests are refused).
create or replace function public.admin_resolve_federation_report(
  p_report_id uuid,
  p_action text,
  p_note text default null
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  report saker_fed.reports;
  note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if p_action not in ('resolve', 'dismiss', 'block_server') then
    raise exception 'Unknown action' using errcode = '22023';
  end if;
  if note is not null and char_length(note) > 1000 then
    raise exception 'Note too long' using errcode = '22023';
  end if;
  select * into report from saker_fed.reports r where r.id = p_report_id for update;
  if report.id is null then
    raise exception 'Report not found' using errcode = 'P0002';
  end if;

  if p_action = 'block_server' then
    insert into saker_fed.blocked_origins (origin) values (report.origin)
    on conflict do nothing;
    -- Stop showing what was already fetched from that server.
    delete from saker_fed.posts p
     using saker_fed.following f, saker_fed.accounts a
     where p.following_id = f.id and f.account_id = a.id and a.origin = report.origin;
    update saker_fed.reports r
       set status = 'resolved', server_blocked = true, resolved_at = now(),
           resolution = coalesce(r.resolution, 'Server blocked')
     where r.origin = report.origin and r.status = 'open' and r.id <> report.id;
  end if;

  update saker_fed.reports r
     set status = case when p_action = 'dismiss' then 'dismissed' else 'resolved' end,
         resolution = note,
         server_blocked = (p_action = 'block_server') or r.server_blocked,
         resolved_at = now()
   where r.id = report.id;

  return jsonb_build_object('id', report.id, 'action', p_action,
                            'server', regexp_replace(report.origin, '^https?://', ''));
end
$$;

-- ── Who may call what ──────────────────────────────────────────────────────

revoke all on function
  saker_fed.parse_handle(text),
  saker_fed.is_blocked(uuid, text, text),
  saker_fed.hides(uuid, text, text),
  saker_fed.comment_author(text, text),
  saker_fed.refuse_blocked_follow(),
  saker_fed.refuse_blocked_request(),
  saker_fed.refuse_blocked_follower()
from public, anon, authenticated;

revoke all on function
  public.federation_block(text),
  public.federation_unblock(text),
  public.federation_blocked(),
  public.federation_hidden_authors(),
  public.federation_report(uuid, uuid, text, text, text, text, text),
  public.federation_feed(integer, date),
  public.federation_post_comments(uuid, uuid),
  public.admin_federation_reports(text, integer),
  public.admin_resolve_federation_report(uuid, text, text)
from public, anon, authenticated;

grant execute on function
  public.federation_block(text),
  public.federation_unblock(text),
  public.federation_blocked(),
  public.federation_hidden_authors(),
  public.federation_report(uuid, uuid, text, text, text, text, text),
  public.federation_feed(integer, date),
  public.federation_post_comments(uuid, uuid)
to authenticated;

grant execute on function
  public.admin_federation_reports(text, integer),
  public.admin_resolve_federation_report(uuid, text, text)
to service_role;

revoke all on saker_fed.blocked_people, saker_fed.reports from public, anon, authenticated;
