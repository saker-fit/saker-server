-- Forward only: the reads and switches behind the redesigned saker.fit admin
-- area (/ops, website repository). Counts, names and timestamps only: no
-- account's content, email or identifiers leave these functions.
--
-- Every function is SECURITY DEFINER with an empty search_path, EXECUTE for
-- service_role only, and refuses a request that carries an end-user identity
-- (42501). The website calls them after its own admin and second-factor check
-- and writes an audit entry before every switch.
--
-- public.admin_overview() RETURNS jsonb
--   {"checked_at": timestamptz,
--    "people": {"signed_in_7d": int, "active_7d": int, "active_30d": int},
--    "pro": {"active": int, "by_store": {"app_store": int, ...}, "self_hosted_customers": int},
--    "ai": {"paused": bool, "today_cost_micro_usd": bigint, "today_requests": int,
--           "month_cost_micro_usd": bigint, "month_requests": int},
--    "push": {"active_devices": int},
--    "uptime": [{"target": text, "is_up": bool, "since": timestamptz|null,
--                "last_checked_at": timestamptz|null, "last_http_status": int|null}],
--    "federation": {"enabled": bool, "clubs_enabled": bool, "remote_people": int,
--                   "following": int, "followers": int, "blocked_servers": int},
--    "medals": {"queued": int, "failed": int, "stuck": int, "ready": int}}
--   "active" counts distinct accounts that logged a workout, food, a health
--   activity or a post in the window. "stuck" medals are claimed with an
--   expired lease.
--
-- public.admin_set_ai_paused(p_paused boolean) RETURNS jsonb
--   Flips private.ai_service_control.paused (ADR-0009, the existing operator
--   switch that refuses every built-in AI call at once). Returns {"paused": bool}.
--
-- public.admin_medal_action(p_medal_key text, p_action text) RETURNS jsonb
--   'pull' or 'regenerate': calls private.pull_medal / private.regenerate_medal,
--   the owner functions from 20261123110000, which stay ungranted.
--
-- public.admin_federation_servers() RETURNS jsonb
--   {"enabled": bool, "clubs_enabled": bool,
--    "blocked": [{"origin": text, "created_at": timestamptz}],
--    "servers": [{"origin": text, "people": int}]}   (top 50 by people)
--
-- public.admin_set_server_blocked(p_origin text, p_blocked boolean) RETURNS jsonb
--   Adds or removes a row in saker_fed.blocked_origins. Blocking also drops
--   posts already fetched from that server, as the report action
--   'block_server' does (20261210100000).
--
-- public.admin_set_federation(p_key text, p_enabled boolean) RETURNS jsonb
--   p_key 'enabled' (following across servers) or 'clubs_enabled'. Writes the
--   text value saker_fed.open_to and the club functions read.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.admin_overview()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.now();
  v_day date := (pg_catalog.now() AT TIME ZONE 'UTC')::date;
  v_month date := pg_catalog.date_trunc('month', pg_catalog.now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'checked_at', v_now,
    'people', pg_catalog.jsonb_build_object(
      'signed_in_7d', (SELECT count(*)::integer FROM auth.users AS u
                        WHERE u.last_sign_in_at >= v_now - interval '7 days'),
      'active_7d', (SELECT count(DISTINCT a.user_id)::integer FROM (
          SELECT w.user_id FROM public.workouts AS w WHERE w.created_at >= v_now - interval '7 days'
          UNION ALL SELECT f.user_id FROM public.food_logs AS f WHERE f.created_at >= v_now - interval '7 days'
          UNION ALL SELECT h.user_id FROM public.health_activities AS h WHERE h.logged_at >= v_now - interval '7 days'
          UNION ALL SELECT p.user_id FROM public.user_posts AS p WHERE p.created_at >= v_now - interval '7 days'
        ) AS a),
      'active_30d', (SELECT count(DISTINCT a.user_id)::integer FROM (
          SELECT w.user_id FROM public.workouts AS w WHERE w.created_at >= v_now - interval '30 days'
          UNION ALL SELECT f.user_id FROM public.food_logs AS f WHERE f.created_at >= v_now - interval '30 days'
          UNION ALL SELECT h.user_id FROM public.health_activities AS h WHERE h.logged_at >= v_now - interval '30 days'
          UNION ALL SELECT p.user_id FROM public.user_posts AS p WHERE p.created_at >= v_now - interval '30 days'
        ) AS a)),
    'pro', pg_catalog.jsonb_build_object(
      'active', (SELECT count(DISTINCT e.user_id)::integer FROM private.entitlements AS e
                  WHERE e.entitlement = 'pro' AND e.active
                    AND (e.expires_at IS NULL OR greatest(e.expires_at, coalesce(e.grace_until, e.expires_at)) > v_now)),
      'by_store', coalesce((SELECT pg_catalog.jsonb_object_agg(s.store, s.n) FROM (
          SELECT coalesce(e.store, 'unknown') AS store, count(DISTINCT e.user_id)::integer AS n
            FROM private.entitlements AS e
           WHERE e.entitlement = 'pro' AND e.active
             AND (e.expires_at IS NULL OR greatest(e.expires_at, coalesce(e.grace_until, e.expires_at)) > v_now)
           GROUP BY 1) AS s), '{}'::jsonb),
      'self_hosted_customers', (SELECT count(*)::integer FROM private.selfhost_pro_customers)),
    'ai', pg_catalog.jsonb_build_object(
      'paused', coalesce((SELECT c.paused FROM private.ai_service_control AS c WHERE c.id), true),
      'today_cost_micro_usd', coalesce((SELECT g.cost_micro_usd FROM private.ai_global_daily_spend AS g WHERE g.day = v_day), 0),
      'today_requests', coalesce((SELECT g.request_count FROM private.ai_global_daily_spend AS g WHERE g.day = v_day), 0),
      'month_cost_micro_usd', coalesce((SELECT sum(g.cost_micro_usd) FROM private.ai_global_daily_spend AS g WHERE g.day >= v_month), 0),
      'month_requests', coalesce((SELECT sum(g.request_count) FROM private.ai_global_daily_spend AS g WHERE g.day >= v_month), 0)),
    'push', pg_catalog.jsonb_build_object(
      'active_devices', (SELECT count(*)::integer FROM public.push_devices AS d WHERE d.disabled_at IS NULL)),
    'uptime', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'target', u.target, 'is_up', u.is_up, 'since', u.since,
        'last_checked_at', u.last_checked_at, 'last_http_status', u.last_http_status) ORDER BY u.target)
        FROM private.uptime_status AS u), '[]'::jsonb),
    'federation', pg_catalog.jsonb_build_object(
      'enabled', coalesce((SELECT s.value FROM saker_fed.settings AS s WHERE s.key = 'enabled'), 'false') = 'true',
      'clubs_enabled', coalesce((SELECT s.value FROM saker_fed.settings AS s WHERE s.key = 'clubs_enabled'), 'false') = 'true',
      'remote_people', (SELECT count(*)::integer FROM saker_fed.remote_people),
      'following', (SELECT count(*)::integer FROM saker_fed.following),
      'followers', (SELECT count(*)::integer FROM saker_fed.followers),
      'blocked_servers', (SELECT count(*)::integer FROM saker_fed.blocked_origins)),
    'medals', pg_catalog.jsonb_build_object(
      'queued', (SELECT count(*)::integer FROM public.race_medals AS m WHERE m.status = 'queued'),
      'failed', (SELECT count(*)::integer FROM public.race_medals AS m WHERE m.status = 'failed'),
      'stuck', (SELECT count(*)::integer FROM public.race_medals AS m
                 WHERE m.status = 'claimed' AND (m.lease_expires_at IS NULL OR m.lease_expires_at < v_now)),
      'ready', (SELECT count(*)::integer FROM public.race_medals AS m WHERE m.status = 'ready')));
END;
$function$;

CREATE FUNCTION public.admin_set_ai_paused(p_paused boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_paused boolean;
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_paused IS NULL THEN
    RAISE EXCEPTION 'paused is required.' USING ERRCODE = '22023';
  END IF;
  UPDATE private.ai_service_control AS c SET paused = p_paused, updated_at = pg_catalog.now()
   WHERE c.id RETURNING c.paused INTO v_paused;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The AI switch row is missing.' USING ERRCODE = 'P0002';
  END IF;
  RETURN pg_catalog.jsonb_build_object('paused', v_paused);
END;
$function$;

CREATE FUNCTION public.admin_medal_action(p_medal_key text, p_action text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_medal_key IS NULL OR pg_catalog.char_length(p_medal_key) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'A medal key is required.' USING ERRCODE = '22023';
  END IF;
  IF p_action = 'pull' THEN
    RETURN private.pull_medal(p_medal_key);
  ELSIF p_action = 'regenerate' THEN
    RETURN private.regenerate_medal(p_medal_key);
  END IF;
  RAISE EXCEPTION 'Unknown medal action.' USING ERRCODE = '22023';
END;
$function$;

CREATE FUNCTION public.admin_federation_servers()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'enabled', coalesce((SELECT s.value FROM saker_fed.settings AS s WHERE s.key = 'enabled'), 'false') = 'true',
    'clubs_enabled', coalesce((SELECT s.value FROM saker_fed.settings AS s WHERE s.key = 'clubs_enabled'), 'false') = 'true',
    'blocked', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'origin', b.origin, 'created_at', b.created_at) ORDER BY b.created_at DESC)
        FROM saker_fed.blocked_origins AS b), '[]'::jsonb),
    'servers', coalesce((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'origin', r.origin, 'people', r.n) ORDER BY r.n DESC, r.origin)
        FROM (SELECT p.origin, count(*)::integer AS n FROM saker_fed.remote_people AS p
               GROUP BY p.origin ORDER BY 2 DESC, 1 LIMIT 50) AS r), '[]'::jsonb));
END;
$function$;

CREATE FUNCTION public.admin_set_server_blocked(p_origin text, p_blocked boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_origin text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_origin, '')));
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF v_origin !~ '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$' THEN
    RAISE EXCEPTION 'Give the server as https://name.example.' USING ERRCODE = '22023';
  END IF;
  IF p_blocked IS NULL THEN
    RAISE EXCEPTION 'blocked is required.' USING ERRCODE = '22023';
  END IF;
  IF p_blocked THEN
    INSERT INTO saker_fed.blocked_origins (origin) VALUES (v_origin) ON CONFLICT DO NOTHING;
    -- Stop showing what was already fetched from that server.
    DELETE FROM saker_fed.posts AS p
     USING saker_fed.following AS f, saker_fed.accounts AS a
     WHERE p.following_id = f.id AND f.account_id = a.id AND a.origin = v_origin;
  ELSE
    DELETE FROM saker_fed.blocked_origins AS b WHERE b.origin = v_origin;
  END IF;
  RETURN pg_catalog.jsonb_build_object('origin', v_origin, 'blocked',
    EXISTS (SELECT 1 FROM saker_fed.blocked_origins AS b WHERE b.origin = v_origin));
END;
$function$;

CREATE FUNCTION public.admin_set_federation(p_key text, p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF private.saker_caller_is_end_user() THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE = '42501';
  END IF;
  IF p_key NOT IN ('enabled', 'clubs_enabled') OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'Unknown federation switch.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO saker_fed.settings (key, value) VALUES (p_key, CASE WHEN p_enabled THEN 'true' ELSE 'false' END)
  ON CONFLICT (key) DO UPDATE SET value = excluded.value;
  RETURN pg_catalog.jsonb_build_object('key', p_key, 'enabled', p_enabled);
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_overview() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_ai_paused(boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_medal_action(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_federation_servers() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_server_blocked(text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_federation(text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_overview() TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_ai_paused(boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_medal_action(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_federation_servers() TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_server_blocked(text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_federation(text, boolean) TO service_role;

COMMENT ON FUNCTION public.admin_overview() IS
  'saker.fit /ops start page: counts only (people active, Pro, AI spend, push, uptime, federation, medals). service_role only.';
COMMENT ON FUNCTION public.admin_set_ai_paused(boolean) IS
  'saker.fit /ops: the ADR-0009 built-in AI switch (private.ai_service_control). service_role only; the website audits each use.';
COMMENT ON FUNCTION public.admin_medal_action(text, text) IS
  'saker.fit /ops: pull or regenerate a race medal through the owner functions. service_role only.';
COMMENT ON FUNCTION public.admin_federation_servers() IS
  'saker.fit /ops: federation switches, blocked servers and the servers people here follow. service_role only.';
COMMENT ON FUNCTION public.admin_set_server_blocked(text, boolean) IS
  'saker.fit /ops: block or unblock another Saker server (saker_fed.blocked_origins). service_role only.';
COMMENT ON FUNCTION public.admin_set_federation(text, boolean) IS
  'saker.fit /ops: turn following or clubs across servers on or off (saker_fed.settings). service_role only.';

COMMIT;
