-- Forward only. Five fixes from the final review before release 1.1. Every function here
-- starts from its live body; the only new column values come from what is already stored.
-- Safe for older apps, the current website and the current Saker API: no signature changes.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Posts from other servers ----------------------------------------------------------------------
-- The other server offers its newest posts. What it no longer offers was deleted, hidden or
-- replaced by newer ones, and a copy of it could not be checked any more: it goes.

CREATE OR REPLACE FUNCTION saker_fed.api_worker_following_result(p_following_id uuid, p_outcome text, p_answer jsonb DEFAULT NULL::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  follow saker_fed.following;
  remote_origin text;
  posts jsonb;
  answer_status text := p_answer ->> 'status';
  seen uuid[];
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

    select coalesce(array_agg((card ->> 'post_id')::uuid), '{}')
      into seen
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

    -- Delivered likes are now part of the fetched cards.
    delete from saker_fed.reactions r where r.following_id = p_following_id and r.synced;

    -- Only what was offered now is kept: anything else may be deleted or hidden over there.
    delete from saker_fed.posts p
     where p.following_id = p_following_id
       and p.remote_post_id <> all (seen);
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
$function$;

-- 2. Reports about comments on posts from other servers -------------------------------------------
-- A comment reaches us through the server the post is on, which may write any name under it. The
-- report keeps that server, and it is the one a moderator sees counted and blocks.
ALTER TABLE saker_fed.reports ADD COLUMN post_origin text
  CONSTRAINT reports_post_origin_check CHECK (post_origin ~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$');
-- Older reports, where the post is still here. Without a post_origin the author's server counts, as before.
UPDATE saker_fed.reports AS r SET post_origin = a.origin
  FROM saker_fed.following AS f
  JOIN saker_fed.accounts AS a ON a.id = f.account_id
  JOIN saker_fed.posts AS p ON p.following_id = f.id
 WHERE r.target_type = 'remote_comment' AND f.user_id = r.reporter_user_id AND p.remote_post_id = r.target_id;

CREATE OR REPLACE FUNCTION public.federation_report(p_account_id uuid, p_post_id uuid, p_reason text, p_note text DEFAULT NULL::text, p_comment_id text DEFAULT NULL::text, p_comment_author text DEFAULT NULL::text, p_comment_body text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      'image_urls', (
        select coalesce(jsonb_agg(u.url order by u.ord), '[]'::jsonb)
          from (select e.value as url, e.ord,
                       sum(octet_length(e.value::text) + 1) over (order by e.ord) as running
                  from jsonb_array_elements(
                         case when jsonb_typeof(card -> 'image_urls') = 'array'
                              then card -> 'image_urls' else '[]'::jsonb end
                       ) with ordinality as e(value, ord)) u
         where u.running <= 4000),
      'image_urls_omitted', (
        select count(*)
          from (select sum(octet_length(e.value::text) + 1) over (order by e.ord) as running
                  from jsonb_array_elements(
                         case when jsonb_typeof(card -> 'image_urls') = 'array'
                              then card -> 'image_urls' else '[]'::jsonb end
                       ) with ordinality as e(value, ord)) u
         where u.running > 4000)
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
    origin, post_origin, username, reason, reporter_note, snapshot
  )
  values (
    caller,
    case when comment_id is null then 'remote_post' else 'remote_comment' end,
    p_post_id, comment_id, author_origin, acc_origin, author_name, reason, note, snap
  )
  returning id into new_id;

  return jsonb_build_object('report_id', new_id, 'status', 'open',
                            'created', true, 'already_reported', false);
end
$function$;

-- `server` is the one that sent the text (the post's), `handle` the name written under it.
CREATE OR REPLACE FUNCTION public.admin_federation_reports(p_status text DEFAULT 'open'::text, p_limit integer DEFAULT 100)
 RETURNS TABLE(id uuid, target_type text, target_id uuid, remote_comment_id text, handle text, server text, reason text, reporter_user_id uuid, reporter_note text, snapshot jsonb, status text, resolution text, server_blocked boolean, resolved_at timestamp with time zone, created_at timestamp with time zone, open_reports_for_server bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select r.id, r.target_type, r.target_id, r.remote_comment_id,
         r.username || '@' || regexp_replace(r.origin, '^https?://', ''),
         regexp_replace(coalesce(r.post_origin, r.origin), '^https?://', ''),
         r.reason, r.reporter_user_id, r.reporter_note,
         case when r.target_type = 'remote_comment' and r.post_origin is not null
              then r.snapshot || jsonb_build_object(
                     'post_server', regexp_replace(r.post_origin, '^https?://', ''))
              else r.snapshot end,
         r.status,
         r.resolution, r.server_blocked, r.resolved_at, r.created_at,
         (select count(*) from saker_fed.reports o
           where coalesce(o.post_origin, o.origin) = coalesce(r.post_origin, r.origin)
             and o.status = 'open')
    from saker_fed.reports r
   where p_status is null or p_status = 'all' or r.status = p_status
   order by r.created_at desc
   limit least(greatest(coalesce(p_limit, 100), 1), 500)
$function$;

CREATE OR REPLACE FUNCTION public.admin_resolve_federation_report(p_report_id uuid, p_action text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  report saker_fed.reports;
  note text := nullif(btrim(coalesce(p_note, '')), '');
  sender text;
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
  sender := coalesce(report.post_origin, report.origin);

  if p_action = 'block_server' then
    insert into saker_fed.blocked_origins (origin) values (sender)
    on conflict do nothing;
    -- Stop showing what was already fetched from that server.
    delete from saker_fed.posts p
     using saker_fed.following f, saker_fed.accounts a
     where p.following_id = f.id and f.account_id = a.id and a.origin = sender;
    update saker_fed.reports r
       set status = 'resolved', server_blocked = true, resolved_at = now(),
           resolution = coalesce(r.resolution, 'Server blocked')
     where coalesce(r.post_origin, r.origin) = sender and r.status = 'open' and r.id <> report.id;
  end if;

  update saker_fed.reports r
     set status = case when p_action = 'dismiss' then 'dismissed' else 'resolved' end,
         resolution = note,
         server_blocked = (p_action = 'block_server') or r.server_blocked,
         resolved_at = now()
   where r.id = report.id;

  return jsonb_build_object('id', report.id, 'action', p_action,
                            'server', regexp_replace(sender, '^https?://', ''));
end
$function$;

-- 3. Blocks of people on other servers -------------------------------------------------------------
-- The stand-in account carries the person's id over there, so a block on it holds whatever they
-- are called. It stays for as long as somebody here blocks them.
CREATE OR REPLACE FUNCTION saker_fed.cleanup()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  -- Requests that were never confirmed.
  DELETE FROM saker_fed.follow_requests r
   WHERE r.attempts >= 6 OR r.created_at < now() - interval '1 hour';
  DELETE FROM saker_fed.club_join_requests r
   WHERE r.attempts >= 6 OR r.created_at < now() - interval '1 hour';
  -- Followers whose follow no longer exists here (removed, blocked, refused).
  DELETE FROM saker_fed.followers f
   WHERE NOT EXISTS (
     SELECT 1 FROM public.user_follows uf
      WHERE uf.follower_id = f.shadow_user_id AND uf.following_id = f.target_user_id);
  -- Club memberships that no longer exist here (removed, banned, declined, left).
  DELETE FROM saker_fed.club_members cm
   WHERE cm.created_at < now() - interval '1 hour'
     AND NOT EXISTS (SELECT 1 FROM public.club_members m
                      WHERE m.club_id = cm.club_id AND m.user_id = cm.shadow_user_id)
     AND NOT EXISTS (SELECT 1 FROM public.club_join_requests r
                      WHERE r.club_id = cm.club_id AND r.user_id = cm.shadow_user_id);
  -- Stand-in accounts that follow nobody, are in no club any more and are blocked by nobody.
  -- A few hundred at a time, so one pass never runs long.
  DELETE FROM auth.users u
   WHERE u.id IN (
     SELECT rp.shadow_user_id FROM saker_fed.remote_people rp
      WHERE rp.created_at < now() - interval '1 hour'
        AND NOT EXISTS (SELECT 1 FROM saker_fed.followers f WHERE f.shadow_user_id = rp.shadow_user_id)
        AND NOT EXISTS (SELECT 1 FROM saker_fed.club_members cm WHERE cm.shadow_user_id = rp.shadow_user_id)
        AND NOT EXISTS (SELECT 1 FROM public.club_members m WHERE m.user_id = rp.shadow_user_id)
        AND NOT EXISTS (SELECT 1 FROM public.user_blocks b WHERE b.blocked_id = rp.shadow_user_id)
      LIMIT 200);
  -- Likes and comments that could not be delivered.
  DELETE FROM saker_fed.reactions r WHERE NOT r.synced AND r.attempts >= 10;
  UPDATE saker_fed.comment_outbox o SET status = 'refused'
   WHERE o.status = 'pending' AND o.attempts >= 10;
  DELETE FROM saker_fed.comment_outbox o WHERE o.created_at < now() - interval '7 days';
  DELETE FROM saker_fed.departures d
   WHERE d.attempts >= 10 OR d.created_at < now() - interval '7 days';
  DELETE FROM saker_fed.club_departures d
   WHERE d.attempts >= 10 OR d.created_at < now() - interval '7 days';
  DELETE FROM saker_fed.club_refusals r WHERE r.created_at < now() - interval '1 day';
  DELETE FROM saker_fed.remote_progress p WHERE p.period_start < (now() - interval '70 days')::date;
  DELETE FROM saker_fed.inbound_comments i WHERE i.created_at < now() - interval '30 days';
  DELETE FROM saker_fed.usage u WHERE u.hour < now() - interval '2 days';
  DELETE FROM saker_fed.accounts a
   WHERE a.updated_at < now() - interval '1 day'
     AND NOT EXISTS (SELECT 1 FROM saker_fed.following f WHERE f.account_id = a.id);
END
$function$;

-- 4. Race results from a Garmin activity -----------------------------------------------------------
-- The app fills the result from the linked activity, so the race post is Garmin data as well
-- (Garmin developer agreement 4.1). Lifted weights never come from an activity.
CREATE OR REPLACE FUNCTION private.saker_post_has_garmin_data(p_post_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_posts p
     WHERE p.id = p_post_id
       AND (
         (p.post_type = 'activity' AND EXISTS (
            SELECT 1 FROM public.health_activities a
             WHERE a.id = p.activity_id AND a.user_id = p.user_id
               AND private.saker_activity_has_garmin_data(a.source, a.summary, a.id)))
         OR (p.post_type = 'workout' AND EXISTS (
            SELECT 1 FROM public.workouts w
             WHERE w.id = p.workout_id AND w.user_id = p.user_id AND w.hr_source = 'garmin'))
         OR (p.post_type = 'daily' AND EXISTS (
            SELECT 1 FROM public.health_daily_summaries s
             WHERE s.user_id = p.user_id AND s.summary_date = p.post_date
               AND (s.source = 'garmin' OR EXISTS (
                     SELECT 1 FROM pg_catalog.jsonb_each_text(s.metric_sources) m
                      WHERE m.value = 'garmin'))))
         OR (p.post_type = 'passport' AND EXISTS (
            SELECT 1 FROM public.user_event_participations e
              JOIN public.health_activities a ON a.id = e.linked_activity_id AND a.user_id = e.user_id
             WHERE e.id = p.passport_entry_id AND e.user_id = p.user_id
               AND e.metrics_type <> 'powerlifting'
               AND private.saker_activity_has_garmin_data(a.source, a.summary, a.id)))
       )
  );
$function$;

-- A race entry that moves to another server keeps the race and what the person typed. A time or
-- distance that is the Garmin activity's own is left empty (0, which the checks there accept).
CREATE FUNCTION private.account_move_race_entry(p_row jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _seconds numeric;
  _metres numeric;
  _course numeric;
  _metrics jsonb := p_row -> 'metrics_payload';
  _metadata jsonb := p_row -> 'metadata_payload';
  _key text;
BEGIN
  SELECT a.duration_seconds, a.distance_m INTO _seconds, _metres
    FROM public.health_activities AS a
   WHERE a.id = (p_row ->> 'linked_activity_id')::bigint AND a.user_id = (p_row ->> 'user_id')::uuid
     AND private.activity_holds_garmin(a.source, a.summary, a.id);
  IF NOT FOUND THEN
    RETURN p_row;
  END IF;
  SELECT i.canonical_distance_meters INTO _course
    FROM public.event_instances AS i WHERE i.id = (p_row ->> 'event_instance_id')::uuid;

  FOREACH _key IN ARRAY ARRAY['timeSeconds', 'totalTimeSeconds'] LOOP
    IF jsonb_typeof(_metrics -> _key) = 'number' AND abs((_metrics ->> _key)::numeric - _seconds) <= 1 THEN
      _metrics := _metrics || jsonb_build_object(_key, 0);
    END IF;
  END LOOP;
  -- The race's own distance is no Garmin number, even where the two happen to agree.
  IF jsonb_typeof(_metrics -> 'distanceMeters') = 'number'
     AND abs((_metrics ->> 'distanceMeters')::numeric - _metres) <= 1
     AND (_metrics ->> 'distanceMeters')::numeric IS DISTINCT FROM _course THEN
    _metrics := _metrics || jsonb_build_object('distanceMeters', COALESCE(_course, 0));
  END IF;
  IF _metadata ->> 'distance_source' LIKE 'health_activity%' THEN
    _metadata := (_metadata - 'resolved_distance_meters') || '{"distance_source":"canonical"}';
  END IF;
  RETURN p_row || jsonb_build_object('metrics_payload', _metrics, 'metadata_payload', _metadata,
    'official_time_seconds', CASE WHEN abs((p_row ->> 'official_time_seconds')::numeric - _seconds) <= 1
                                  THEN 'null'::jsonb ELSE p_row -> 'official_time_seconds' END);
END;
$function$;

CREATE OR REPLACE FUNCTION private.account_move_outgoing(p_section text, p_row jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  CASE p_section
    WHEN 'health_activities' THEN
      IF private.activity_holds_garmin(p_row ->> 'source', p_row -> 'summary', (p_row ->> 'id')::bigint) THEN
        RETURN NULL;
      END IF;
    WHEN 'activity_performance_exclusions' THEN
      -- A mark on an activity that stays behind.
      IF p_row ->> 'source_type' = 'health_activity' AND EXISTS (SELECT 1 FROM public.health_activities AS a
           WHERE a.id::text = p_row ->> 'source_id' AND private.activity_holds_garmin(a.source, a.summary, a.id)) THEN
        RETURN NULL;
      END IF;
    WHEN 'user_posts' THEN
      -- A post a moderator took down does not come back by moving.
      IF COALESCE((p_row ->> 'moderation_hidden')::boolean, false)
         OR private.saker_post_has_garmin_data((p_row ->> 'id')::uuid)
         OR EXISTS (SELECT 1 FROM public.health_activities AS a
                     WHERE a.id = (p_row ->> 'activity_id')::bigint
                       AND private.activity_holds_garmin(a.source, a.summary, a.id)) THEN
        RETURN NULL;
      END IF;
    WHEN 'user_event_participations' THEN
      RETURN private.account_move_clean(p_section, private.account_move_race_entry(p_row));
    WHEN 'templates_links' THEN
      RETURN jsonb_build_object('id', p_row -> 'id', 'latest_version_id', p_row -> 'latest_version_id');
    WHEN 'planned_workouts_links' THEN
      RETURN jsonb_build_object('id', p_row -> 'id', 'is_completed', p_row -> 'is_completed',
        'completed_workout_id', p_row -> 'completed_workout_id',
        'completed_health_activity_id', p_row -> 'completed_health_activity_id',
        'superseded_by_planned_workout_id', p_row -> 'superseded_by_planned_workout_id');
    ELSE
      NULL;
  END CASE;
  RETURN private.account_move_clean(p_section, p_row);
END;
$function$;

-- 5. A map picture without its route ---------------------------------------------------------------
-- The phone sends the picture first and the route after it. Until the route is here (or when it
-- never arrives) nobody knows which part the map hides, so other people get no samples or laps.
CREATE OR REPLACE FUNCTION public.get_post_activity_details(target_post_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_owner uuid;
  v_activity bigint;
  v_summary jsonb;
  v_streams jsonb;
  v_shown jsonb;
  v_laps jsonb;
  v_route jsonb;
  v_source text;
  v_vis record;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT up.user_id, up.activity_id INTO v_owner, v_activity
    FROM public.user_posts AS up
   WHERE up.id = target_post_id
     AND up.post_type = 'activity'
     AND up.activity_id IS NOT NULL
     AND up.deleted = false
     AND COALESCE(up.moderation_hidden, false) = false;
  IF NOT FOUND OR NOT public._can_view_post(v_caller, target_post_id) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_vis FROM private.saker_post_viewer_visibility(v_caller, v_owner);
  IF v_vis.activity IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  SELECT s.source, s.streams, s.laps, ha.summary
    INTO v_source, v_streams, v_laps, v_summary
    FROM public.health_activity_streams AS s
    JOIN public.health_activities AS ha ON ha.id = s.activity_id
   WHERE s.activity_id = v_activity AND s.user_id = v_owner AND ha.user_id = v_owner;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_caller <> v_owner THEN
    -- The map of this activity, on this post or on another one.
    SELECT r.segments INTO v_route
      FROM private.post_routes AS r
      JOIN public.user_posts AS up ON up.id = r.post_id AND up.user_id = r.user_id
     WHERE up.activity_id = v_activity AND up.user_id = v_owner AND up.deleted = false
     ORDER BY (r.post_id = target_post_id) DESC, r.created_at DESC
     LIMIT 1;
    IF FOUND THEN
      v_shown := private.saker_streams_on_route(v_streams, v_route);
      IF v_shown IS DISTINCT FROM v_streams THEN
        v_streams := COALESCE(v_shown, '{}'::jsonb);
        v_laps := '[]'::jsonb;
      END IF;
    ELSIF EXISTS (
      SELECT 1 FROM public.user_posts AS up,
             unnest(up.image_urls || up.media_storage_paths || up.image_url) AS picture(path)
       WHERE up.activity_id = v_activity AND up.user_id = v_owner AND up.deleted = false
         AND picture.path ~ '_route_map_[0-9]+\.png') THEN
      v_streams := '{}'::jsonb;
      v_laps := '[]'::jsonb;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'source', v_source,
    'device_name', v_summary ->> 'device_name',
    'elevation_gain_m', v_summary -> 'elevation_gain_m',
    -- Named keys only, so a key added to the stored samples later is not shared by accident.
    'streams', jsonb_strip_nulls(jsonb_build_object(
      't', v_streams -> 't',
      'dist', v_streams -> 'dist',
      'speed', v_streams -> 'speed',
      'elev', v_streams -> 'elev',
      'hr', CASE WHEN v_vis.heart_rate IS TRUE THEN v_streams -> 'hr' END)),
    'laps', COALESCE((
      SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
               'index', l.v -> 'index',
               'start_offset_s', l.v -> 'start_offset_s',
               'duration_s', l.v -> 'duration_s',
               'distance_m', l.v -> 'distance_m',
               'avg_speed_mps', l.v -> 'avg_speed_mps',
               'elevation_gain_m', l.v -> 'elevation_gain_m',
               'avg_hr', CASE WHEN v_vis.heart_rate IS TRUE THEN l.v -> 'avg_hr' END,
               'max_hr', CASE WHEN v_vis.heart_rate IS TRUE THEN l.v -> 'max_hr' END)) ORDER BY l.ord)
        FROM jsonb_array_elements(v_laps) WITH ORDINALITY AS l(v, ord)
       WHERE jsonb_typeof(l.v) = 'object'), '[]'::jsonb),
    'best_efforts', CASE WHEN v_vis.run_performances IS TRUE
      THEN private.activity_best_efforts_ranked(v_activity) ELSE '[]'::jsonb END);
END;
$function$;

-- 6. Push stays with the sign-in that asked for it -------------------------------------------------
-- A phone registers with its session. A session keeps its id while its tokens are renewed, so push
-- goes on; once it is ended from anywhere (sign out everywhere, a new password), the phone gets
-- nothing more. No foreign key: Auth ends sessions by itself and must never wait for this table.
-- Phones registered before this have no session noted. They keep getting push while the account is
-- signed in anywhere, and get their own session at the next registration (weekly).
ALTER TABLE public.push_devices ADD COLUMN session_id uuid;

CREATE FUNCTION private.push_session_live(p_user uuid, p_session uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM auth.sessions AS s
     WHERE s.user_id = p_user AND (p_session IS NULL OR s.id = p_session)
       AND (s.not_after IS NULL OR s.not_after > now()));
$function$;

CREATE OR REPLACE FUNCTION public.register_push_device(p_provider text, p_platform text, p_token text, p_environment text DEFAULT 'production'::text, p_app_build integer DEFAULT NULL::integer, p_previous_device_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
  _token text := btrim(COALESCE(p_token, ''));
  _env text := COALESCE(NULLIF(btrim(p_environment), ''), 'production');
  _session text := auth.jwt() ->> 'session_id';
  _id uuid;
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF p_provider IS NULL OR p_provider NOT IN ('apns', 'fcm', 'gateway')
     OR p_platform IS NULL OR p_platform NOT IN ('ios', 'android')
     OR _env NOT IN ('production', 'sandbox') THEN
    RAISE EXCEPTION 'invalid push device' USING ERRCODE = '22023';
  END IF;

  -- Token shapes.
  IF p_provider = 'apns' AND (_token !~ '^[0-9a-fA-F]+$' OR char_length(_token) NOT BETWEEN 64 AND 200) THEN
    RAISE EXCEPTION 'invalid push token' USING ERRCODE = '22023';
  ELSIF p_provider = 'fcm' AND (_token !~ '^[A-Za-z0-9_:.-]+$' OR char_length(_token) < 20) THEN
    RAISE EXCEPTION 'invalid push token' USING ERRCODE = '22023';
  ELSIF p_provider = 'gateway' AND (_token !~ '^v1\.[A-Za-z0-9_-]+$' OR char_length(_token) < 43) THEN
    RAISE EXCEPTION 'invalid push token' USING ERRCODE = '22023';
  END IF;
  IF p_provider = 'apns' THEN
    _token := lower(_token);
  END IF;

  -- A token belongs to one phone: when another account signed in on it, the
  -- token moves to the account signed in now.
  DELETE FROM public.push_devices AS d
   WHERE d.provider = p_provider AND d.token = _token AND d.user_id <> _caller;

  INSERT INTO public.push_devices AS d (
    user_id, provider, platform, token, environment, app_build, session_id)
  VALUES (
    _caller, p_provider, p_platform, _token, _env, p_app_build,
    CASE WHEN _session ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN _session::uuid END)
  ON CONFLICT ON CONSTRAINT push_devices_token_unique DO UPDATE
     SET platform = EXCLUDED.platform,
         environment = EXCLUDED.environment,
         app_build = EXCLUDED.app_build,
         session_id = EXCLUDED.session_id,
         updated_at = now(),
         failure_count = 0,
         disabled_at = NULL,
         disabled_reason = NULL
  RETURNING d.id INTO _id;

  IF p_previous_device_id IS NOT NULL AND p_previous_device_id <> _id THEN
    DELETE FROM public.push_devices AS d
     WHERE d.id = p_previous_device_id AND d.user_id = _caller;
  END IF;

  -- At most 10 devices per account: the least recently registered go.
  DELETE FROM public.push_devices AS d
   WHERE d.user_id = _caller
     AND d.id IN (
       SELECT x.id FROM public.push_devices AS x
        WHERE x.user_id = _caller
        ORDER BY x.updated_at DESC, x.id
        OFFSET 10);

  RETURN _id;
END;
$function$;

CREATE OR REPLACE FUNCTION private.push_enqueue_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _queued integer;
BEGIN
  BEGIN
    -- Cheapest test first: most accounts have no push device.
    IF NOT EXISTS (
      SELECT 1 FROM public.push_devices AS d
       WHERE d.user_id = NEW.user_id AND d.disabled_at IS NULL
          AND private.push_session_live(d.user_id, d.session_id)) THEN
      RETURN NULL;
    END IF;
    IF NOT private.push_allowed(NEW.user_id, NEW.actor_id, NEW.type) THEN
      RETURN NULL;
    END IF;

    INSERT INTO private.push_deliveries (notification_id, device_id, user_id)
    SELECT NEW.id, d.id, d.user_id
      FROM public.push_devices AS d
     WHERE d.user_id = NEW.user_id AND d.disabled_at IS NULL
       AND private.push_session_live(d.user_id, d.session_id)
     ORDER BY d.updated_at DESC
     LIMIT 10
    ON CONFLICT ON CONSTRAINT push_deliveries_once DO NOTHING;
    GET DIAGNOSTICS _queued = ROW_COUNT;

    IF _queued > 0 THEN
      PERFORM private.push_wake(false);
    END IF;
  EXCEPTION
    WHEN OTHERS THEN
      RAISE WARNING 'push for notification % not queued: % (%)',
        NEW.id, SQLERRM, SQLSTATE;
  END;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.push_claim(p_token text, p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _limit integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
  _claimed bigint[];
  _result jsonb;
BEGIN
  IF NOT private.push_secret_matches(p_token) THEN
    RAISE EXCEPTION 'push sender not authorized' USING ERRCODE = '42501';
  END IF;

  WITH due AS (
    SELECT d.id
      FROM private.push_deliveries AS d
     WHERE (d.status = 'pending' AND d.next_attempt_at <= now())
        OR (d.status = 'sending' AND d.locked_until < now())
     ORDER BY d.next_attempt_at, d.id
     LIMIT _limit
     FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE private.push_deliveries AS d
       SET status = 'sending',
           locked_until = now() + interval '2 minutes',
           attempts = d.attempts + 1,
           updated_at = now()
      FROM due
     WHERE d.id = due.id
    RETURNING d.id
  )
  SELECT COALESCE(array_agg(id), ARRAY[]::bigint[]) INTO _claimed FROM claimed;

  IF cardinality(_claimed) = 0 THEN
    RETURN '[]'::jsonb;
  END IF;

  UPDATE private.push_deliveries AS d
     SET status = CASE WHEN dev.disabled_at IS NOT NULL
                         OR NOT private.push_session_live(dev.user_id, dev.session_id) THEN 'gone' ELSE 'suppressed' END,
         locked_until = NULL,
         updated_at = now()
    FROM public.notifications AS n, public.push_devices AS dev
   WHERE d.id = ANY (_claimed)
     AND n.id = d.notification_id
     AND dev.id = d.device_id
     AND (dev.disabled_at IS NOT NULL
          OR NOT private.push_session_live(dev.user_id, dev.session_id)
          OR NOT private.push_allowed(n.user_id, n.actor_id, n.type));

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', d.id,
           'attempt', d.attempts,
           'provider', dev.provider,
           'platform', dev.platform,
           'token', dev.token,
           'environment', dev.environment,
           'device_id', dev.id,
           'notification_id', n.id,
           'type', n.type,
           'reference_id', n.reference_id,
           'actor_id', n.actor_id,
           'message', left(n.message, 240)
         ) ORDER BY d.id), '[]'::jsonb)
    INTO _result
    FROM private.push_deliveries AS d
    JOIN public.push_devices AS dev ON dev.id = d.device_id
    JOIN public.notifications AS n ON n.id = d.notification_id
   WHERE d.id = ANY (_claimed) AND d.status = 'sending';

  RETURN _result;
END;
$function$;

CREATE OR REPLACE FUNCTION private.push_sweep()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  _configured boolean;
  _expired integer;
  _skipped integer := 0;
  _deleted integer;
  _devices integer;
  _woke boolean := false;
BEGIN
  -- A social push older than an hour is no longer worth a buzz.
  UPDATE private.push_deliveries
     SET status = 'expired', locked_until = NULL, updated_at = now()
   WHERE status IN ('pending', 'sending')
     AND created_at < now() - interval '1 hour';
  GET DIAGNOSTICS _expired = ROW_COUNT;

  UPDATE private.push_deliveries AS d
     SET status = 'gone', locked_until = NULL, updated_at = now()
    FROM public.push_devices AS dev
   WHERE dev.id = d.device_id AND dev.disabled_at IS NOT NULL
     AND d.status = 'pending';

  SELECT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'push_sender_url'
                   AND NULLIF(btrim(COALESCE(decrypted_secret, '')), '') IS NOT NULL)
     AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'push_sender_secret'
                   AND NULLIF(btrim(COALESCE(decrypted_secret, '')), '') IS NOT NULL)
    INTO _configured;

  IF NOT _configured THEN
    -- Nothing can deliver them: close them now so they do not pile up.
    UPDATE private.push_deliveries
       SET status = 'skipped_unconfigured', locked_until = NULL,
           last_error = 'push sender not configured', updated_at = now()
     WHERE status IN ('pending', 'sending');
    GET DIAGNOSTICS _skipped = ROW_COUNT;
  ELSIF EXISTS (
    SELECT 1 FROM private.push_deliveries AS d
     WHERE (d.status = 'pending' AND d.next_attempt_at <= now())
        OR (d.status = 'sending' AND d.locked_until < now())) THEN
    _woke := private.push_wake(true);
  END IF;

  DELETE FROM private.push_deliveries
   WHERE status NOT IN ('pending', 'sending')
     AND updated_at < now() - interval '7 days';
  GET DIAGNOSTICS _deleted = ROW_COUNT;

  DELETE FROM public.push_devices
   WHERE (disabled_at IS NOT NULL AND disabled_at < now() - interval '90 days')
      OR updated_at < now() - interval '400 days'
      -- An ended session never comes back; signing in again registers the phone anew.
      OR (session_id IS NOT NULL AND NOT private.push_session_live(user_id, session_id));
  GET DIAGNOSTICS _devices = ROW_COUNT;

  RETURN jsonb_build_object('expired', _expired, 'skipped_unconfigured', _skipped,
    'deleted', _deleted, 'devices_deleted', _devices, 'woke', _woke);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_revoke_account_sessions(p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_deleted integer;
  v_ai integer;
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_user IS NULL THEN
    RAISE EXCEPTION 'An account id is required.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM auth.sessions WHERE user_id = p_user;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  DELETE FROM public.push_devices WHERE user_id = p_user;
  -- Round 6 (OPC-01): Connect AI delegations are not Auth sessions; end them too.
  UPDATE private.ai_connections
     SET revoked_at = clock_timestamp()
   WHERE user_id = p_user AND revoked_at IS NULL;
  GET DIAGNOSTICS v_ai = ROW_COUNT;
  RETURN jsonb_build_object('revoked_sessions', v_deleted, 'revoked_ai_connections', v_ai);
END;
$function$;

REVOKE ALL ON FUNCTION private.account_move_race_entry(jsonb), private.push_session_live(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
