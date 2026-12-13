-- Following people on other Saker servers ("federation"), version 1.
-- Safe to run more than once.
--
-- How it works, with Alice on server A following Bob on server B:
--   1. Alice's app calls federation_follow('bob@b.example') on A. A makes a
--      secret token for this one follow.
--   2. A's server tells B: "alice at A wants to follow bob", with the token.
--   3. B does not trust that yet. B calls A back at A's own address and asks
--      "do you really have this follow with this token?". Only the real A can
--      say yes.
--   4. B then creates a stand-in account for alice@A and makes it follow Bob
--      through the normal follow rules, so Bob's privacy settings, follow
--      approval, blocks and removal all work exactly as for a local follower.
--   5. A fetches Bob's posts from B with the token. B answers with exactly
--      what that stand-in follower is allowed to see.
--   6. Alice's app reads those posts with federation_feed().
--
-- Posts are only ever pulled. No server can write into another server.
--
-- Who may call what:
--   * public.federation_*  the app, for signed-in people.
--   * saker_fed.api_*      only the Saker API's database role (saker_semantic).
--     Other servers reach them through the Saker API, never directly, so no
--     function here can be run by an anonymous caller of the Data API.

-- Adding the links to auth.users needs a brief lock on that table. Give up
-- quickly instead of queueing behind a long transaction and holding up
-- sign-ins; the migration can simply be run again.
set lock_timeout = '5s';

create schema if not exists saker_fed;
revoke all on schema saker_fed from public;

-- ── On the following side (server A) ───────────────────────────────────────

create table if not exists saker_fed.accounts (
  id uuid primary key default gen_random_uuid(),
  origin text not null check (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  username text not null check (username ~ '^[a-z0-9_]{3,24}$'),
  display_name text check (display_name is null or char_length(display_name) <= 80),
  updated_at timestamptz not null default now(),
  unique (origin, username)
);

create table if not exists saker_fed.following (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  account_id uuid not null references saker_fed.accounts (id) on delete cascade,
  token text not null unique,
  -- requesting: not yet delivered to the other server
  -- waiting:    delivered; the other server has not confirmed or the person
  --             has not accepted yet
  -- accepted:   posts are being fetched
  -- ended:      the other side removed, refused or no longer knows the follow
  -- leaving:    this person unfollowed; the other server is told, then the
  --             row is deleted
  status text not null default 'requesting'
    check (status in ('requesting', 'waiting', 'accepted', 'ended', 'leaving')),
  attempts integer not null default 0,
  last_error text check (last_error is null or char_length(last_error) <= 200),
  created_at timestamptz not null default now(),
  checked_at timestamptz,
  unique (user_id, account_id)
);

create table if not exists saker_fed.posts (
  following_id uuid not null references saker_fed.following (id) on delete cascade,
  remote_post_id uuid not null,
  post_date date not null,
  position integer not null,
  card jsonb not null check (octet_length(card::text) <= 32768),
  fetched_at timestamptz not null default now(),
  primary key (following_id, remote_post_id)
);
create index if not exists posts_feed_idx
  on saker_fed.posts (following_id, post_date desc, position);

alter table saker_fed.posts drop constraint if exists posts_card_check;
alter table saker_fed.posts add constraint posts_card_check
  check (octet_length(card::text) <= 65536);

-- A like this person gave to a post on another server, until that server has it.
create table if not exists saker_fed.reactions (
  id uuid primary key default gen_random_uuid(),
  following_id uuid not null references saker_fed.following (id) on delete cascade,
  remote_post_id uuid not null,
  liked boolean not null,
  synced boolean not null default false,
  attempts integer not null default 0,
  updated_at timestamptz not null default now(),
  unique (following_id, remote_post_id)
);

-- A comment this person wrote on a post on another server, until it is there.
create table if not exists saker_fed.comment_outbox (
  id uuid primary key default gen_random_uuid(),
  following_id uuid not null references saker_fed.following (id) on delete cascade,
  remote_post_id uuid not null,
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  status text not null default 'pending' check (status in ('pending', 'refused')),
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);
alter table saker_fed.reactions enable row level security;
alter table saker_fed.comment_outbox enable row level security;

-- ── On the followed side (server B) ────────────────────────────────────────

-- One stand-in local account for each person on another server.
create table if not exists saker_fed.remote_people (
  shadow_user_id uuid primary key references auth.users (id) on delete cascade,
  origin text not null check (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  username text not null check (username ~ '^[a-z0-9_]{3,24}$'),
  created_at timestamptz not null default now(),
  unique (origin, username)
);

create table if not exists saker_fed.followers (
  token text primary key check (char_length(token) between 32 and 128),
  origin text not null check (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  username text not null check (username ~ '^[a-z0-9_]{3,24}$'),
  target_user_id uuid not null references auth.users (id) on delete cascade,
  shadow_user_id uuid references auth.users (id) on delete cascade,
  verified boolean not null default false,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  unique (origin, username, target_user_id)
);

-- Comments that arrived from other servers, so a repeated delivery adds nothing.
create table if not exists saker_fed.inbound_comments (
  client_id uuid primary key,
  token text not null,
  created_at timestamptz not null default now()
);
alter table saker_fed.inbound_comments enable row level security;

-- Follow requests from other servers that have not been confirmed yet. They
-- live apart from confirmed followers, so an unconfirmed request can never
-- change or remove a real follow.
create table if not exists saker_fed.follow_requests (
  token text primary key check (token ~ '^[0-9a-f]{64}$'),
  origin text not null check (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  username text not null check (username ~ '^[a-z0-9_]{3,24}$'),
  remote_user_id uuid not null,
  target_user_id uuid not null references auth.users (id) on delete cascade,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  unique (origin, remote_user_id, target_user_id)
);
alter table saker_fed.follow_requests enable row level security;
delete from saker_fed.followers where not verified or shadow_user_id is null;

-- The other server's own, permanent id for the person. A username can be
-- given up and taken by someone else; this id cannot.
alter table saker_fed.remote_people add column if not exists remote_user_id uuid;
create unique index if not exists remote_people_remote_id_key
  on saker_fed.remote_people (origin, remote_user_id);

-- Servers this server's operator refuses to deal with.
create table if not exists saker_fed.blocked_origins (
  origin text primary key check (origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$'),
  created_at timestamptz not null default now()
);
alter table saker_fed.blocked_origins enable row level security;

-- Follows that ended here without the usual unfollow (the account was
-- deleted), so the other server can still be told.
create table if not exists saker_fed.departures (
  token text primary key,
  origin text not null,
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);
alter table saker_fed.departures enable row level security;

-- How many likes and comments each person sent to other servers per hour.
create table if not exists saker_fed.usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  hour timestamptz not null,
  likes integer not null default 0,
  comments integer not null default 0,
  primary key (user_id, hour)
);
alter table saker_fed.usage enable row level security;

-- Earlier versions kept these functions in public, open to the Data API.
drop function if exists public.saker_fed_worker_following(text, integer);
drop function if exists public.saker_fed_worker_following_result(text, uuid, text, jsonb);
drop function if exists public.saker_fed_worker_unverified(text, integer);
drop function if exists public.saker_fed_worker_verified(text, text, boolean);
drop function if exists public.saker_fed_worker_outbox(text, integer);
drop function if exists public.saker_fed_worker_outbox_result(text, text, uuid, text);
drop function if exists public.saker_fed_worker_outbox_result(text, text, uuid, text, text);
drop function if exists public.saker_fed_request_follow(text, text, text, text);
drop function if exists public.saker_fed_request_follow(text, uuid, text, text, text);
drop function if exists public.saker_fed_confirm(text, text, text, text);
drop function if exists public.saker_fed_confirm(text, uuid, text, text, text);
drop function if exists public.saker_fed_pull(text);
drop function if exists public.saker_fed_unfollow(text);
drop function if exists public.saker_fed_like(text, uuid, boolean);
drop function if exists public.saker_fed_comment(text, uuid, text, uuid);
drop function if exists saker_fed.assert_worker(text);

-- Deleting an account looks up every row that points at it.
create index if not exists followers_target_idx on saker_fed.followers (target_user_id);
create index if not exists followers_shadow_idx on saker_fed.followers (shadow_user_id);
create index if not exists follow_requests_target_idx on saker_fed.follow_requests (target_user_id);

alter table saker_fed.accounts enable row level security;
alter table saker_fed.following enable row level security;
alter table saker_fed.posts enable row level security;
alter table saker_fed.remote_people enable row level security;
alter table saker_fed.followers enable row level security;

-- ── Helpers ────────────────────────────────────────────────────────────────

create table if not exists saker_fed.settings (
  key text primary key,
  value text not null
);
alter table saker_fed.settings enable row level security;

-- Off until the operator turns it on. The Community Server kit does that in
-- server/community/federation.sql, which also records the server's address
-- and the hash of the worker key. Nothing below works for other servers
-- while this says false.
insert into saker_fed.settings (key, value) values ('enabled', 'false')
on conflict (key) do nothing;
delete from saker_fed.settings where key = 'worker_key_sha256';

create or replace function saker_fed.here() returns text
language sql stable set search_path = '' as $$
  select value from saker_fed.settings where key = 'origin'
$$;


-- Runs the rest of the current transaction as one local account, so Saker's
-- own privacy rules decide what a stand-in follower may do and see.
create or replace function saker_fed.act_as(p_user uuid) returns void
language plpgsql set search_path = '' as $$
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', p_user, 'role', 'authenticated')::text,
    true
  );
end
$$;

-- One spelling per server: lower-case name, no trailing dot, no default
-- port, and a real name instead of a bare address.
create or replace function saker_fed.valid_origin(p_origin text) returns boolean
language sql immutable set search_path = '' as $$
  select p_origin is not null
     and char_length(p_origin) <= 280
     and p_origin ~ '^https?://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+(:[0-9]{1,5})?$'
     and p_origin !~ '^https://[^:]+:443$'
     and p_origin !~ '^http://[^:]+:80$'
     and p_origin !~ '\.[0-9]+(:[0-9]+)?$'
$$;

-- False when the operator turned following across servers off, or refuses
-- this particular server or the domain it is under. Every function other
-- servers can call checks it.
create or replace function saker_fed.open_to(p_origin text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((select value from saker_fed.settings where key = 'enabled'), 'false') = 'true'
     and (p_origin is null
          or not exists (
            select 1
              from saker_fed.blocked_origins b,
                   lateral (select regexp_replace(b.origin, '^https?://|:[0-9]+$', '', 'g') as host) blocked,
                   lateral (select regexp_replace(p_origin, '^https?://|:[0-9]+$', '', 'g') as host) asked
             where asked.host = blocked.host
                or right(asked.host, char_length(blocked.host) + 1) = '.' || blocked.host))
$$;

-- Dates and times from another server, or null when they are not real ones.
create or replace function saker_fed.safe_date(p_text text) returns date
language plpgsql immutable set search_path = '' as $$
begin
  if p_text is null or p_text !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' then return null; end if;
  return p_text::date;
exception when others then
  return null;
end
$$;

create or replace function saker_fed.safe_time(p_text text) returns timestamptz
language plpgsql immutable set search_path = '' as $$
begin
  if p_text is null
     or p_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$' then
    return null;
  end if;
  return p_text::timestamptz;
exception when others then
  return null;
end
$$;

-- Counts one like or comment sent to another server and refuses past the
-- hourly limit.
create or replace function saker_fed.count_usage(p_user uuid, p_kind text) returns void
language plpgsql set search_path = '' as $$
declare
  this_hour timestamptz := date_trunc('hour', now());
  row_now saker_fed.usage;
begin
  insert into saker_fed.usage as u (user_id, hour, likes, comments)
  values (p_user, this_hour,
          (p_kind = 'like')::integer,
          (p_kind = 'comment')::integer)
  on conflict (user_id, hour) do update
    set likes = u.likes + excluded.likes,
        comments = u.comments + excluded.comments
  returning u.* into row_now;
  if (p_kind = 'like' and row_now.likes > 300)
     or (p_kind = 'comment' and row_now.comments > 30) then
    raise exception 'Too many in one hour. Try again later.' using errcode = '54000';
  end if;
end
$$;

-- Keeps only what this version understands from a post another server sent,
-- with every value checked, so a faulty or hostile server cannot break the
-- feed for the people who follow it.
create or replace function saker_fed.clean_card(p_card jsonb, p_origin text) returns jsonb
language sql immutable set search_path = '' as $$
  select
    coalesce((
      select jsonb_object_agg(e.key, e.value)
        from jsonb_each(p_card) e
       where (e.key in ('caption', 'title', 'workout_name', 'activity_type_label',
                        'activity_name', 'activity_source')
              and jsonb_typeof(e.value) = 'string'
              and char_length(e.value #>> '{}') <= 2000)
          or (e.key in ('exercise_count', 'total_volume_kg', 'duration_seconds',
                        'total_distance_m', 'total_activity_seconds', 'avg_hr',
                        'total_calories', 'sleep_seconds', 'total_steps', 'resting_hr',
                        'total_set_count', 'max_hr', 'activity_calories',
                        'total_calories_burned')
              and jsonb_typeof(e.value) = 'number')
          or (e.key in ('muscle_volumes', 'hr_zone_data', 'running_best_effort')
              and jsonb_typeof(e.value) = 'object')
          or (e.key in ('workout_exercise_previews', 'pr_badges')
              and jsonb_typeof(e.value) = 'array')
    ), '{}'::jsonb)
    || jsonb_build_object(
         'post_id', p_card ->> 'post_id',
         'post_date', p_card ->> 'post_date',
         'post_type', case when p_card ->> 'post_type' in ('daily', 'workout', 'activity', 'passport')
                           then p_card ->> 'post_type' else 'daily' end,
         'like_count', case when jsonb_typeof(p_card -> 'like_count') = 'number'
                            then least(greatest((p_card ->> 'like_count')::numeric, 0), 1000000)::integer
                            else 0 end,
         'comment_count', case when jsonb_typeof(p_card -> 'comment_count') = 'number'
                               then least(greatest((p_card ->> 'comment_count')::numeric, 0), 1000000)::integer
                               else 0 end,
         'liked_by_me', coalesce(jsonb_typeof(p_card -> 'liked_by_me') = 'boolean'
                                 and (p_card ->> 'liked_by_me')::boolean, false),
         -- Pictures may only come from the server the post is on.
         'image_urls', coalesce((
           select jsonb_agg(u.value order by u.n)
             from jsonb_array_elements(
                    case when jsonb_typeof(p_card -> 'image_urls') = 'array'
                         then p_card -> 'image_urls' else '[]'::jsonb end
                  ) with ordinality as u (value, n)
            where jsonb_typeof(u.value) = 'string'
              and char_length(u.value #>> '{}') <= 2000
              and p_origin like 'https://%'
              and left(u.value #>> '{}', char_length(p_origin) + 1) = p_origin || '/'
              and u.n <= 10
         ), '[]'::jsonb),
         'comments', coalesce((
           select jsonb_agg(jsonb_build_object(
                    'id', left(c.value ->> 'id', 64),
                    'author', left(coalesce(c.value ->> 'author', 'Someone'), 120),
                    'body', left(coalesce(c.value ->> 'body', ''), 1000),
                    'created_at', case
                      when saker_fed.safe_time(c.value ->> 'created_at') is not null
                      then c.value ->> 'created_at' end,
                    'mine', coalesce(jsonb_typeof(c.value -> 'mine') = 'boolean'
                                     and (c.value ->> 'mine')::boolean, false)
                  ) order by c.n)
             from jsonb_array_elements(
                    case when jsonb_typeof(p_card -> 'comments') = 'array'
                         then p_card -> 'comments' else '[]'::jsonb end
                  ) with ordinality as c (value, n)
            where jsonb_typeof(c.value) = 'object' and c.n <= 20
         ), '[]'::jsonb)
       )
$$;

-- Housekeeping, run by the worker on every pass.
create or replace function saker_fed.cleanup() returns void
language plpgsql set search_path = '' as $$
begin
  -- Requests that were never confirmed.
  delete from saker_fed.follow_requests r
   where r.attempts >= 6 or r.created_at < now() - interval '1 hour';
  -- Followers whose follow no longer exists here (removed, blocked, refused).
  delete from saker_fed.followers f
   where not exists (
     select 1 from public.user_follows uf
      where uf.follower_id = f.shadow_user_id and uf.following_id = f.target_user_id);
  -- Stand-in accounts that follow nobody any more.
  -- A few hundred at a time, so one pass never runs long.
  delete from auth.users u
   where u.id in (
     select rp.shadow_user_id from saker_fed.remote_people rp
      where rp.created_at < now() - interval '1 hour'
        and not exists (select 1 from saker_fed.followers f where f.shadow_user_id = rp.shadow_user_id)
      limit 200);
  -- Likes and comments that could not be delivered.
  delete from saker_fed.reactions r where not r.synced and r.attempts >= 10;
  update saker_fed.comment_outbox o set status = 'refused'
   where o.status = 'pending' and o.attempts >= 10;
  delete from saker_fed.comment_outbox o where o.created_at < now() - interval '7 days';
  delete from saker_fed.departures d
   where d.attempts >= 10 or d.created_at < now() - interval '7 days';
  delete from saker_fed.inbound_comments i where i.created_at < now() - interval '30 days';
  delete from saker_fed.usage u where u.hour < now() - interval '2 days';
  delete from saker_fed.accounts a
   where a.updated_at < now() - interval '1 day'
     and not exists (select 1 from saker_fed.following f where f.account_id = a.id);
end
$$;

-- When a follow disappears without an unfollow (its account was deleted),
-- remember to tell the other server.
create or replace function saker_fed.note_departure() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.status in ('waiting', 'accepted') then
    insert into saker_fed.departures (token, origin)
    select old.token, a.origin from saker_fed.accounts a where a.id = old.account_id
    on conflict do nothing;
  end if;
  return old;
end
$$;
drop trigger if exists following_departure on saker_fed.following;
create trigger following_departure
  before delete on saker_fed.following
  for each row execute function saker_fed.note_departure();

create or replace function saker_fed.b64url(p_bytes bytea) returns text
language sql immutable set search_path = '' as $$
  select translate(replace(encode(p_bytes, 'base64'), E'\n', ''), '+/=', '-_')
$$;

-- A link to one of the owner's post pictures that works for one hour.
-- Returns null for anything that is not a file in that owner's own folder.
create or replace function saker_fed.signed_picture(p_owner uuid, p_ref text)
returns text
language plpgsql stable set search_path = '' as $$
declare
  path text := substring(
    p_ref from '(?:^|/post-images/)(' || p_owner::text || '/[A-Za-z0-9._-]{1,200})$'
  );
  secret text;
  unsigned text;
begin
  if path is null then return null; end if;
  select value into secret from saker_fed.settings where key = 'storage_jwt_secret';
  if secret is null or secret = '' then return null; end if;
  unsigned := saker_fed.b64url(convert_to('{"alg":"HS256","typ":"JWT"}', 'utf8'))
    || '.'
    || saker_fed.b64url(convert_to(jsonb_build_object(
         'url', 'post-images/' || path,
         'iat', extract(epoch from now())::bigint,
         'exp', extract(epoch from now())::bigint + 3600
       )::text, 'utf8'));
  -- Files may live at another address than the server's public one.
  return coalesce(
           (select value from saker_fed.settings where key = 'storage_origin'),
           saker_fed.here())
    || '/storage/v1/object/sign/post-images/' || path
    || '?token=' || unsigned || '.'
    || saker_fed.b64url(extensions.hmac(
         convert_to(unsigned, 'utf8'), convert_to(secret, 'utf8'), 'sha256'));
end
$$;

-- ── For the app (signed-in people on this server) ──────────────────────────

create or replace function public.federation_follow(p_handle text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  handle text := lower(btrim(coalesce(p_handle, '')));
  parts text[];
  remote_origin text;
  account saker_fed.accounts;
  follow saker_fed.following;
begin
  if caller is null then raise exception 'Not authenticated'; end if;
  perform public._assert_social_account_not_suspended(caller);
  handle := regexp_replace(handle, '^@', '');
  parts := regexp_match(handle, '^([a-z0-9_]{3,24})@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+(:[0-9]{1,5})?)$');
  if parts is null then
    raise exception 'Write the person as name@their.server' using errcode = '22023';
  end if;
  -- Other servers are reached over HTTPS. The http form exists only so two
  -- test servers on one machine can talk; the server refuses it otherwise.
  remote_origin := case
    when saker_fed.here() like 'http://%' then 'http://' || parts[2]
    else 'https://' || parts[2]
  end;
  if not saker_fed.valid_origin(remote_origin) then
    raise exception 'Write the person as name@their.server' using errcode = '22023';
  end if;
  if not saker_fed.open_to(remote_origin) then
    raise exception 'This server does not follow people on that server.' using errcode = '42501';
  end if;
  if remote_origin = saker_fed.here() then
    raise exception 'That person is on this server. Follow them from search.' using errcode = '22023';
  end if;
  if (select count(*) from saker_fed.following f where f.user_id = caller) >= 500 then
    raise exception 'You follow the most people on other servers that one account can.' using errcode = '54000';
  end if;

  insert into saker_fed.accounts (origin, username)
  values (remote_origin, parts[1])
  on conflict (origin, username) do update set updated_at = now()
  returning * into account;

  insert into saker_fed.following (user_id, account_id, token)
  values (caller, account.id, encode(extensions.gen_random_bytes(32), 'hex'))
  on conflict (user_id, account_id) do update
    set status = case
          when saker_fed.following.status in ('ended', 'leaving') then 'requesting'
          else saker_fed.following.status
        end,
        attempts = case
          when saker_fed.following.status in ('ended', 'leaving') then 0
          else saker_fed.following.attempts
        end,
        checked_at = case
          when saker_fed.following.status in ('ended', 'leaving') then null
          else saker_fed.following.checked_at
        end
  returning * into follow;

  return jsonb_build_object(
    'account_id', account.id,
    'handle', account.username || '@' || regexp_replace(account.origin, '^https?://', ''),
    'status', follow.status
  );
end
$$;

create or replace function public.federation_unfollow(p_account_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid();
begin
  if caller is null then raise exception 'Not authenticated'; end if;
  delete from saker_fed.posts p using saker_fed.following f
   where p.following_id = f.id and f.user_id = caller and f.account_id = p_account_id;
  -- Never delivered: nothing to tell the other server.
  delete from saker_fed.following f
   where f.user_id = caller and f.account_id = p_account_id and f.status = 'requesting';
  update saker_fed.following f
     set status = 'leaving', attempts = 0, checked_at = null
   where f.user_id = caller and f.account_id = p_account_id;
end
$$;

create or replace function public.federation_following()
returns table (
  account_id uuid,
  handle text,
  username text,
  server text,
  display_name text,
  status text
)
language sql stable security definer set search_path = '' as $$
  select a.id,
         a.username || '@' || regexp_replace(a.origin, '^https?://', ''),
         a.username,
         regexp_replace(a.origin, '^https?://', ''),
         a.display_name,
         f.status
    from saker_fed.following f
    join saker_fed.accounts a on a.id = f.account_id
   where f.user_id = auth.uid() and f.status <> 'leaving'
   order by f.created_at desc
$$;

-- Posts from the people this account follows on other servers, newest first.
-- Each card has the same fields as a get_social_feed row, plus author_server.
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
     and (before_date is null or p.post_date < before_date)
   order by p.post_date desc, p.position, p.remote_post_id
   limit least(greatest(coalesce(lim, 20), 1), 50)
$$;

-- Like or unlike a post from another server. It shows at once here and is
-- delivered to the other server in the background.
create or replace function public.federation_set_like(
  p_account_id uuid,
  p_post_id uuid,
  p_liked boolean
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  follow_id uuid;
begin
  if caller is null then raise exception 'Not authenticated'; end if;
  perform public._assert_social_account_not_suspended(caller);
  select f.id into follow_id
    from saker_fed.following f
    join saker_fed.posts p on p.following_id = f.id and p.remote_post_id = p_post_id
   where f.user_id = caller and f.account_id = p_account_id and f.status = 'accepted';
  if follow_id is null then raise exception 'Post not found' using errcode = 'P0002'; end if;
  perform saker_fed.count_usage(caller, 'like');
  insert into saker_fed.reactions (following_id, remote_post_id, liked)
  values (follow_id, p_post_id, coalesce(p_liked, false))
  on conflict (following_id, remote_post_id) do update
    set liked = excluded.liked, synced = false, attempts = 0, updated_at = now();
end
$$;

create or replace function public.federation_add_comment(
  p_account_id uuid,
  p_post_id uuid,
  p_body text
)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  follow_id uuid;
  new_id uuid;
begin
  if caller is null then raise exception 'Not authenticated'; end if;
  perform public._assert_social_account_not_suspended(caller);
  if p_body is null or char_length(btrim(p_body)) not between 1 and 1000 then
    raise exception 'A comment needs 1 to 1000 characters' using errcode = '22023';
  end if;
  select f.id into follow_id
    from saker_fed.following f
    join saker_fed.posts p on p.following_id = f.id and p.remote_post_id = p_post_id
   where f.user_id = caller and f.account_id = p_account_id and f.status = 'accepted';
  if follow_id is null then raise exception 'Post not found' using errcode = 'P0002'; end if;
  perform saker_fed.count_usage(caller, 'comment');
  insert into saker_fed.comment_outbox (following_id, remote_post_id, body)
  values (follow_id, p_post_id, btrim(p_body))
  returning id into new_id;
  return new_id;
end
$$;

-- The comments on a post from another server, oldest first, followed by this
-- person's own comments that are still on their way.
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
    select f.id as following_id, p.card
      from saker_fed.following f
      join saker_fed.posts p on p.following_id = f.id and p.remote_post_id = p_post_id
     where f.user_id = auth.uid() and f.account_id = p_account_id and f.status = 'accepted'
  )
  select c ->> 'id', c ->> 'author', c ->> 'body',
         saker_fed.safe_time(c ->> 'created_at'), coalesce((c ->> 'mine')::boolean, false), 'sent'
    from post, jsonb_array_elements(coalesce(post.card -> 'comments', '[]'::jsonb)) c
  union all
  select o.id::text, 'You', o.body, o.created_at, true,
         case o.status when 'refused' then 'refused' else 'sending' end
    from post
    join saker_fed.comment_outbox o
      on o.following_id = post.following_id and o.remote_post_id = p_post_id
   order by 4
$$;

-- ── For other servers (no sign-in; every call is checked another way) ──────

-- Step 2: another server says one of its people wants to follow someone here.
-- Nothing is trusted until this server has called that server back.
create or replace function saker_fed.api_request_follow(
  p_follower text,
  p_follower_id uuid,
  p_follower_origin text,
  p_target text,
  p_token text
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  target uuid;
  answer constant jsonb := jsonb_build_object('ok', true);
begin
  -- The answer is always the same, so it tells the caller nothing about who
  -- exists here or whether a limit was reached.
  if p_follower is null or p_follower !~ '^[a-z0-9_]{3,24}$'
     or p_target is null or p_target !~ '^[a-z0-9_]{3,24}$'
     or p_follower_id is null
     or not saker_fed.valid_origin(p_follower_origin)
     -- Both servers must use the same scheme (https outside test setups).
     or split_part(p_follower_origin, ':', 1) <> split_part(saker_fed.here(), ':', 1)
     or p_token is null or p_token !~ '^[0-9a-f]{64}$'
     or p_follower_origin = saker_fed.here()
     or not saker_fed.open_to(p_follower_origin) then
    return answer;
  end if;
  select up.id into target from public.user_profiles up where up.username = p_target;
  if target is null
     or exists (select 1 from saker_fed.remote_people rp where rp.shadow_user_id = target) then
    return answer;
  end if;
  -- Limits on what one server, and all servers together, can queue or create.
  if (select count(*) from saker_fed.follow_requests r where r.origin = p_follower_origin) >= 50
     or (select count(*) from saker_fed.follow_requests r where r.target_user_id = target) >= 20
     or (select count(*) from saker_fed.follow_requests) >= 2000
     or (select count(*) from saker_fed.remote_people rp
          where rp.origin = p_follower_origin
            and rp.created_at > now() - interval '1 day') >= 100
     -- All servers together, so many made-up server names gain nothing.
     or (select count(*) from saker_fed.remote_people rp
          where rp.created_at > now() - interval '1 day') >= 2000
     or (select count(*) from public.user_follows uf
          join saker_fed.remote_people rp on rp.shadow_user_id = uf.follower_id
         where uf.following_id = target and uf.status = 'pending') >= 50 then
    return answer;
  end if;
  begin
    insert into saker_fed.follow_requests (token, origin, username, remote_user_id, target_user_id)
    values (p_token, p_follower_origin, p_follower, p_follower_id, target)
    -- A request already waiting keeps its own token: nobody who merely
    -- knows a person's id can swap it for theirs.
    on conflict (origin, remote_user_id, target_user_id) do nothing;
  exception when unique_violation then
    null;
  end;
  return answer;
end
$$;

-- Step 3, asked of server A by server B: "is this follow really yours?"
create or replace function saker_fed.api_confirm(
  p_follower text,
  p_follower_id uuid,
  p_target text,
  p_target_origin text,
  p_token text
)
returns boolean
language sql stable security definer set search_path = '' as $$
  select saker_fed.open_to(p_target_origin) and exists (
    select 1
      from saker_fed.following f
      join saker_fed.accounts a on a.id = f.account_id
      join public.user_profiles up on up.id = f.user_id
     where f.token = p_token
       and f.status in ('requesting', 'waiting', 'accepted')
       and f.user_id = p_follower_id
       and up.username = p_follower
       and a.username = p_target
       and a.origin = p_target_origin
  )
$$;

-- Step 5: the following server fetches posts with its token.
create or replace function saker_fed.api_pull(p_token text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  follower saker_fed.followers;
  follow_status text;
  profile record;
  cards jsonb;
begin
  if not saker_fed.open_to(null) then
    return jsonb_build_object('status', 'ended');
  end if;
  select * into follower from saker_fed.followers f where f.token = p_token;
  if not found then
    -- Not confirmed yet, or not known at all.
    if exists (select 1 from saker_fed.follow_requests r where r.token = p_token) then
      return jsonb_build_object('status', 'waiting');
    end if;
    return jsonb_build_object('status', 'unknown');
  end if;
  if not saker_fed.open_to(follower.origin) then
    return jsonb_build_object('status', 'ended');
  end if;
  select uf.status into follow_status
    from public.user_follows uf
   where uf.follower_id = follower.shadow_user_id
     and uf.following_id = follower.target_user_id;
  if follow_status is null then
    -- Removed, refused or blocked on this server.
    delete from saker_fed.followers f where f.token = p_token;
    return jsonb_build_object('status', 'ended');
  end if;
  if follow_status <> 'accepted' then
    return jsonb_build_object('status', 'waiting');
  end if;

  select up.username, up.display_name into profile
    from public.user_profiles up where up.id = follower.target_user_id;

  perform saker_fed.act_as(follower.shadow_user_id);
  select coalesce(jsonb_agg(
           (to_jsonb(feed) - 'image_url' - 'image_urls' - 'author_avatar_url'
              - 'author_id' - 'ordinality')
           || jsonb_build_object(
                -- Pictures this follower may see, as links that expire.
                'image_urls', coalesce((
                  select jsonb_agg(link order by n)
                    from unnest(feed.image_urls) with ordinality as ref (value, n),
                         lateral saker_fed.signed_picture(follower.target_user_id, ref.value) as link
                   where link is not null and n <= 10
                ), '[]'::jsonb),
                'comments', coalesce((
                  select jsonb_agg(jsonb_build_object(
                           'id', c.id,
                           'author', coalesce(
                             (select rp.username || '@' || regexp_replace(rp.origin, '^https?://', '')
                                from saker_fed.remote_people rp where rp.shadow_user_id = c.user_id),
                             -- A local name can never contain "@", so it cannot
                             -- pass for someone on another server.
                             c.username, 'Someone'),
                           'body', left(c.body, 1000),
                           'created_at', c.created_at,
                           'mine', c.user_id = follower.shadow_user_id
                         ) order by c.created_at)
                    from (
                      select * from public.get_post_comments(feed.post_id) pc
                       order by pc.created_at desc limit 20
                    ) c
                ), '[]'::jsonb)
              )
           order by feed.ordinality), '[]'::jsonb)
    into cards
    from public.get_user_feed(follower.target_user_id, 20, null)
         with ordinality as feed;

  return jsonb_build_object(
    'status', 'accepted',
    'profile', jsonb_build_object(
      'username', profile.username,
      'display_name', profile.display_name
    ),
    'posts', cards
  );
end
$$;

create or replace function saker_fed.api_unfollow(p_token text)
returns void
language plpgsql security definer set search_path = '' as $$
declare follower saker_fed.followers;
begin
  delete from saker_fed.follow_requests r where r.token = p_token;
  delete from saker_fed.followers f where f.token = p_token returning * into follower;
  if follower.shadow_user_id is not null then
    delete from public.user_follows uf
     where uf.follower_id = follower.shadow_user_id
       and uf.following_id = follower.target_user_id;
  end if;
end
$$;

-- A follower on another server likes or unlikes a post here. The stand-in
-- account does it through the normal like rules.
create or replace function saker_fed.api_like(
  p_token text,
  p_post_id uuid,
  p_liked boolean
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare follower saker_fed.followers;
begin
  select * into follower from saker_fed.followers f
   where f.token = p_token and f.shadow_user_id is not null
     and saker_fed.open_to(f.origin);
  if not found or not exists (
    select 1 from public.user_posts p
     where p.id = p_post_id and p.user_id = follower.target_user_id
  ) then
    return jsonb_build_object('ok', false);
  end if;
  begin
    perform saker_fed.act_as(follower.shadow_user_id);
    if coalesce(p_liked, false) then
      perform public.like_post(p_post_id);
    else
      perform public.unlike_post(p_post_id);
    end if;
  exception when others then
    return jsonb_build_object('ok', false);
  end;
  return jsonb_build_object('ok', true);
end
$$;

-- A follower on another server comments on a post here, through the normal
-- comment rules. p_client_id makes a repeated delivery harmless.
create or replace function saker_fed.api_comment(
  p_token text,
  p_post_id uuid,
  p_body text,
  p_client_id uuid
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare follower saker_fed.followers;
begin
  select * into follower from saker_fed.followers f
   where f.token = p_token and f.shadow_user_id is not null
     and saker_fed.open_to(f.origin);
  if not found or p_client_id is null
     or p_body is null or char_length(btrim(p_body)) not between 1 and 1000
     or not exists (
       select 1 from public.user_posts p
        where p.id = p_post_id and p.user_id = follower.target_user_id
     ) then
    return jsonb_build_object('ok', false);
  end if;
  if exists (select 1 from saker_fed.inbound_comments i where i.client_id = p_client_id) then
    return jsonb_build_object('ok', true);
  end if;
  begin
    perform saker_fed.act_as(follower.shadow_user_id);
    perform public.add_comment(p_post_id, btrim(p_body), null);
    insert into saker_fed.inbound_comments (client_id, token) values (p_client_id, p_token);
  exception when others then
    return jsonb_build_object('ok', false);
  end;
  return jsonb_build_object('ok', true);
end
$$;

-- ── For this server's own background worker (needs the worker key) ────────────

-- Work for the following side: follows to deliver, to refresh, or to end.
create or replace function saker_fed.api_worker_following(p_limit integer default 50)
returns table (
  following_id uuid,
  status text,
  token text,
  origin text,
  target text,
  follower text,
  follower_id uuid
)
language plpgsql security definer set search_path = '' as $$
begin
  return query
  with due as (
    select f.id
      from saker_fed.following f
     where f.status in ('requesting', 'waiting', 'accepted', 'leaving')
       and (f.checked_at is null
            or f.checked_at < now() - make_interval(secs => least(3600, 30 * power(2, least(f.attempts, 7)))))
     order by f.checked_at nulls first
     limit least(greatest(coalesce(p_limit, 50), 1), 200)
     for update skip locked
  ), touched as (
    update saker_fed.following f set checked_at = now()
      from due where f.id = due.id
    returning f.*
  )
  select t.id, t.status, t.token, a.origin, a.username, up.username, t.user_id
    from touched t
    join saker_fed.accounts a on a.id = t.account_id
    join public.user_profiles up on up.id = t.user_id
   where up.username is not null;
end
$$;

-- Records what the other server answered for one follow.
create or replace function saker_fed.api_worker_following_result(
  p_following_id uuid,
  p_outcome text,
  p_answer jsonb default null
)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  follow saker_fed.following;
  remote_origin text;
  posts jsonb;
  answer_status text := p_answer ->> 'status';
  seen uuid[];
  oldest date;
begin
  select * into follow from saker_fed.following f where f.id = p_following_id for update;
  if not found then return; end if;

  if p_outcome = 'failed' then
    update saker_fed.following f
       set attempts = f.attempts + 1,
           last_error = left(coalesce(p_answer ->> 'error', 'unreachable'), 200)
     where f.id = p_following_id;
    -- A server that stays unreachable for an unfollow is given up on.
    delete from saker_fed.following f
     where f.id = p_following_id and f.status = 'leaving' and f.attempts >= 8;
    -- So is a follow that could never be delivered (about two days of tries).
    update saker_fed.following f set status = 'ended'
     where f.id = p_following_id and f.status = 'requesting' and f.attempts >= 50;
    return;
  end if;

  if follow.status = 'leaving' then
    delete from saker_fed.following f where f.id = p_following_id;
    return;
  end if;

  if p_outcome = 'delivered' then
    update saker_fed.following f
       set status = 'waiting', attempts = 0, last_error = null, checked_at = null
     where f.id = p_following_id and f.status = 'requesting';
    return;
  end if;

  -- p_outcome = 'pulled'. Everything the other server sent is checked first.
  select a.origin into remote_origin from saker_fed.accounts a where a.id = follow.account_id;
  select coalesce(jsonb_agg(saker_fed.clean_card(item.card, remote_origin) order by item.n), '[]'::jsonb)
    into posts
    from jsonb_array_elements(
           case when jsonb_typeof(p_answer -> 'posts') = 'array'
                then p_answer -> 'posts' else '[]'::jsonb end
         ) with ordinality as item (card, n)
   where jsonb_typeof(item.card) = 'object'
     and item.card ->> 'post_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     and saker_fed.safe_date(item.card ->> 'post_date') is not null
     and item.n <= 30;
  if answer_status = 'accepted' then
    update saker_fed.following f
       set status = 'accepted', attempts = 3, last_error = null
     where f.id = p_following_id;
    update saker_fed.accounts a
       set display_name = case
             when jsonb_typeof(p_answer -> 'profile' -> 'display_name') = 'string'
             then left(nullif(btrim(p_answer -> 'profile' ->> 'display_name'), ''), 80)
           end,
           updated_at = now()
     where a.id = follow.account_id;

    select coalesce(array_agg((card ->> 'post_id')::uuid), '{}'),
           coalesce(min((card ->> 'post_date')::date), '-infinity'::date)
      into seen, oldest
      from jsonb_array_elements(posts) card
     where card ->> 'post_id' ~ '^[0-9a-f-]{36}$'
       and card ->> 'post_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';

    insert into saker_fed.posts (following_id, remote_post_id, post_date, position, card)
    select p_following_id,
           (card ->> 'post_id')::uuid,
           (card ->> 'post_date')::date,
           ordinality::integer,
           card
      from jsonb_array_elements(posts)
           with ordinality as item (card, ordinality)
     where card ->> 'post_id' ~ '^[0-9a-f-]{36}$'
       and card ->> 'post_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       and octet_length(card::text) <= 65536
     order by ordinality
     limit 50
    on conflict (following_id, remote_post_id) do update
      set card = excluded.card,
          post_date = excluded.post_date,
          position = excluded.position,
          fetched_at = now();

    -- Only the newest posts are kept, however many the other server sends
    -- over time.
    delete from saker_fed.posts p
     where p.following_id = p_following_id
       and p.remote_post_id not in (
         select k.remote_post_id from saker_fed.posts k
          where k.following_id = p_following_id
          order by k.post_date desc, k.fetched_at desc, k.position
          limit 50);

    -- Delivered likes are now part of the fetched cards.
    delete from saker_fed.reactions r where r.following_id = p_following_id and r.synced;

    -- A post that is no longer offered was deleted or hidden over there.
    delete from saker_fed.posts p
     where p.following_id = p_following_id
       and p.remote_post_id <> all (seen)
       and p.post_date >= oldest;
  elsif answer_status = 'waiting' then
    update saker_fed.following f
       set status = 'waiting', attempts = least(f.attempts + 1, 5), last_error = null
     where f.id = p_following_id;
    delete from saker_fed.posts p where p.following_id = p_following_id;
  else
    update saker_fed.following f
       set status = 'ended', last_error = null
     where f.id = p_following_id;
    delete from saker_fed.posts p where p.following_id = p_following_id;
  end if;
end
$$;

-- Work for the followed side: requests that still need the call back.
create or replace function saker_fed.api_worker_unverified(p_limit integer default 50)
returns table (token text, origin text, follower text, follower_id uuid, target text)
language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform saker_fed.cleanup();
  exception when others then
    null; -- housekeeping must never stop the real work
  end;
  return query
  with due as (
    select r.token
      from saker_fed.follow_requests r
     where r.attempts < 6
     order by r.attempts, r.created_at
     limit least(greatest(coalesce(p_limit, 50), 1), 200)
     for update skip locked
  ), touched as (
    update saker_fed.follow_requests r set attempts = r.attempts + 1
      from due where r.token = due.token
    returning r.*
  )
  select t.token, t.origin, t.username, t.remote_user_id, up.username
    from touched t
    join public.user_profiles up on up.id = t.target_user_id;
end
$$;

-- The other server confirmed (or denied) a request. On yes, the stand-in
-- account is created and follows through the normal follow rules.
create or replace function saker_fed.api_worker_verified(p_token text, p_confirmed boolean)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  request saker_fed.follow_requests;
  shadow uuid;
  stale uuid;
  shadow_name text;
  label text;
begin
  delete from saker_fed.follow_requests r where r.token = p_token returning * into request;
  if request.token is null or not coalesce(p_confirmed, false) then return; end if;
  if not saker_fed.open_to(request.origin) then return; end if;
  label := left(request.username || '@' || regexp_replace(request.origin, '^https?://', ''), 40);

  begin
    -- The same name now belongs to a different person on that server: the
    -- earlier person's stand-in, and everything it followed, goes first.
    for stale in
      select rp.shadow_user_id from saker_fed.remote_people rp
       where rp.origin = request.origin and rp.username = request.username
         and rp.remote_user_id is distinct from request.remote_user_id
    loop
      delete from auth.users u where u.id = stale;
    end loop;

    select rp.shadow_user_id into shadow
      from saker_fed.remote_people rp
     where rp.origin = request.origin and rp.remote_user_id = request.remote_user_id;

    if shadow is null then
      shadow := gen_random_uuid();
      -- A random name, so nobody can take it in advance.
      shadow_name := 'fed_' || encode(extensions.gen_random_bytes(10), 'hex');
      -- A stand-in account. It has no password, is marked as not signing in
      -- with email, and is banned from signing in at all.
      insert into auth.users (
        id, instance_id, aud, role, email, is_sso_user, banned_until,
        email_confirmed_at, confirmation_token, recovery_token,
        email_change_token_new, email_change,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at
      ) values (
        shadow, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        shadow_name || '@federated.invalid', true, '2999-01-01T00:00:00Z',
        now(), '', '', '', '',
        jsonb_build_object('provider', 'saker_federation', 'providers', jsonb_build_array('saker_federation')),
        jsonb_build_object('username', shadow_name, 'display_name', label),
        now(), now()
      );
      insert into saker_fed.remote_people (shadow_user_id, origin, username, remote_user_id)
      values (shadow, request.origin, request.username, request.remote_user_id);
      update public.user_profiles up
         set is_public = false,
             bio = 'Follows from ' || regexp_replace(request.origin, '^https?://', '')
       where up.id = shadow;
    else
      -- The person may have changed their name over there.
      update saker_fed.remote_people rp set username = request.username
       where rp.shadow_user_id = shadow and rp.username <> request.username;
      update public.user_profiles up set display_name = label where up.id = shadow;
      update public.profiles p set display_name = label where p.id = shadow;
    end if;

    -- One follow per person and target, whatever name they had before.
    delete from saker_fed.followers f
     where f.shadow_user_id = shadow and f.target_user_id = request.target_user_id;
    insert into saker_fed.followers (token, origin, username, target_user_id, shadow_user_id, verified)
    values (request.token, request.origin, request.username, request.target_user_id, shadow, true)
    on conflict (origin, username, target_user_id) do update
      set token = excluded.token, shadow_user_id = excluded.shadow_user_id, verified = true;

    perform saker_fed.act_as(shadow);
    perform public.follow_user(request.target_user_id);
  exception when others then
    -- Blocked, suspended or otherwise not possible: the request ends here
    -- and nothing of it is kept.
    null;
  end;
end
$$;

-- Likes and comments waiting to go to other servers.
create or replace function saker_fed.api_worker_outbox(p_limit integer default 50)
returns table (
  kind text,
  id uuid,
  token text,
  origin text,
  post_id uuid,
  liked boolean,
  body text
)
language plpgsql security definer set search_path = '' as $$
begin
  return query
  with likes as (
    update saker_fed.reactions r set attempts = r.attempts + 1
     where r.id in (
       select r2.id from saker_fed.reactions r2
        where not r2.synced and r2.attempts < 10
        order by r2.updated_at limit least(greatest(coalesce(p_limit, 50), 1), 200)
        for update skip locked)
    returning r.*
  ), comments as (
    update saker_fed.comment_outbox o set attempts = o.attempts + 1
     where o.id in (
       select o2.id from saker_fed.comment_outbox o2
        where o2.status = 'pending' and o2.attempts < 10
        order by o2.created_at limit least(greatest(coalesce(p_limit, 50), 1), 200)
        for update skip locked)
    returning o.*
  )
  , leaving as (
    update saker_fed.departures d set attempts = d.attempts + 1
     where d.token in (
       select d2.token from saker_fed.departures d2
        order by d2.attempts, d2.created_at limit 50
        for update skip locked)
    returning d.*
  )
  select 'leave', null::uuid, d.token, d.origin, null::uuid, null::boolean, null::text
    from leaving d
  union all
  select 'like', l.id, f.token, a.origin, l.remote_post_id, l.liked, null::text
    from likes l
    join saker_fed.following f on f.id = l.following_id and f.status = 'accepted'
    join saker_fed.accounts a on a.id = f.account_id
  union all
  select 'comment', c.id, f.token, a.origin, c.remote_post_id, null::boolean, c.body
    from comments c
    join saker_fed.following f on f.id = c.following_id and f.status = 'accepted'
    join saker_fed.accounts a on a.id = f.account_id;
end
$$;

-- What the other server answered. p_outcome: delivered, refused (the other
-- server said no; not tried again) or failed (unreachable; tried again).
create or replace function saker_fed.api_worker_outbox_result(
  p_kind text,
  p_id uuid,
  p_outcome text,
  p_token text default null
)
returns void
language plpgsql security definer set search_path = '' as $$
declare follow_id uuid;
begin
  if p_outcome = 'failed' then return; end if;
  if p_kind = 'leave' then
    delete from saker_fed.departures d where d.token = p_token;
    return;
  end if;
  if p_kind = 'like' then
    if p_outcome = 'delivered' then
      update saker_fed.reactions r set synced = true where r.id = p_id
      returning r.following_id into follow_id;
    else
      delete from saker_fed.reactions r where r.id = p_id;
    end if;
  elsif p_kind = 'comment' then
    if p_outcome = 'delivered' then
      delete from saker_fed.comment_outbox o where o.id = p_id
      returning o.following_id into follow_id;
    else
      update saker_fed.comment_outbox o set status = 'refused' where o.id = p_id;
    end if;
  end if;
  -- Fetch the post again soon, so the new count or comment shows.
  if follow_id is not null then
    update saker_fed.following f set checked_at = null where f.id = follow_id;
  end if;
end
$$;

-- ── Who may call what ──────────────────────────────────────────────────────

revoke all on all functions in schema saker_fed from public, anon, authenticated;

revoke all on function
  public.federation_follow(text),
  public.federation_unfollow(uuid),
  public.federation_following(),
  public.federation_feed(integer, date),
  public.federation_set_like(uuid, uuid, boolean),
  public.federation_add_comment(uuid, uuid, text),
  public.federation_post_comments(uuid, uuid)
from public, anon, authenticated;

grant execute on function
  public.federation_follow(text),
  public.federation_unfollow(uuid),
  public.federation_following(),
  public.federation_feed(integer, date),
  public.federation_set_like(uuid, uuid, boolean),
  public.federation_add_comment(uuid, uuid, text),
  public.federation_post_comments(uuid, uuid)
to authenticated;

-- Everything in saker_fed is closed. Only the Saker API's database role may
-- run the api_ functions, and it can reach no table in the schema.
revoke all on all functions in schema saker_fed from public, anon, authenticated;
revoke all on all tables in schema saker_fed from public, anon, authenticated;
revoke all on schema saker_fed from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'saker_semantic') then
    create role saker_semantic nologin noinherit nobypassrls;
  end if;
end
$$;
revoke all on all functions in schema saker_fed from saker_semantic;
grant usage on schema saker_fed to saker_semantic;
grant execute on function
  saker_fed.api_request_follow(text, uuid, text, text, text),
  saker_fed.api_confirm(text, uuid, text, text, text),
  saker_fed.api_pull(text),
  saker_fed.api_unfollow(text),
  saker_fed.api_like(text, uuid, boolean),
  saker_fed.api_comment(text, uuid, text, uuid),
  saker_fed.api_worker_following(integer),
  saker_fed.api_worker_following_result(uuid, text, jsonb),
  saker_fed.api_worker_unverified(integer),
  saker_fed.api_worker_verified(text, boolean),
  saker_fed.api_worker_outbox(integer),
  saker_fed.api_worker_outbox_result(text, uuid, text, text)
to saker_semantic;
