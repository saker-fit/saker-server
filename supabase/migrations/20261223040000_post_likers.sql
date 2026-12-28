-- Forward only: who liked a post.
--
-- Two read functions for signed-in people. Nothing here writes, and no existing
-- function, table or policy changes.
--
--   public.get_post_like_previews(p_post_ids uuid[])
--     For a page of posts at once (at most 50): how many people other than the
--     caller liked each post, and up to three of them for the profile photos on
--     the card. The caller is left out because the app shows "you" by itself,
--     so a tap on the heart changes the line without asking again.
--   public.get_post_likers(p_post_id uuid, ...)
--     The full list, a page at a time: the caller, then people the caller
--     follows, then everyone else, newest like first in each group.
--
-- Who is shown, in both:
--   * nothing for a post the caller cannot see (public._can_view_post);
--   * nobody who blocked the caller or whom the caller blocked;
--   * nobody whose social account is suspended;
--   * private accounts are shown by name, as they are in comments and follower
--     lists. Their profile and photo keep their own access rules.
-- The count covers the people the caller can be shown, so it agrees with the list.
--
-- Someone from another Saker server likes a post here through a stand-in account.
-- They are shown as name@their.server, never by the stand-in's own username.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION private.post_visible_likers(p_caller uuid, p_post uuid)
RETURNS TABLE (user_id uuid, liked_at timestamptz, rank integer)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT l.user_id, l.created_at,
         CASE WHEN l.user_id = p_caller THEN 0
              WHEN f.follower_id IS NOT NULL THEN 1
              ELSE 2 END
    FROM public.post_likes AS l
    LEFT JOIN public.user_follows AS f
      ON f.follower_id = p_caller AND f.following_id = l.user_id AND f.status = 'accepted'
   WHERE l.post_id = p_post
     AND EXISTS (SELECT 1 FROM public.user_profiles AS p WHERE p.id = l.user_id)
     AND (l.user_id = p_caller OR (
       -- public._is_user_socially_suspended, written out: a call for each like is slow
       -- on a post with many.
       NOT EXISTS (
         SELECT 1 FROM public.social_account_moderation AS m
          WHERE m.user_id = l.user_id AND m.is_suspended)
       AND NOT EXISTS (
         SELECT 1 FROM public.user_blocks AS b
          WHERE (b.blocker_id = p_caller AND b.blocked_id = l.user_id)
             OR (b.blocker_id = l.user_id AND b.blocked_id = p_caller))));
$function$;

-- One person as the app shows them.
CREATE FUNCTION private.post_liker_card(p_user uuid)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT jsonb_build_object(
           'user_id', p.id,
           'username', CASE WHEN r.shadow_user_id IS NULL THEN p.username ELSE r.username END,
           'display_name', CASE WHEN r.shadow_user_id IS NULL THEN p.display_name ELSE r.username END,
           'avatar_url', CASE WHEN r.shadow_user_id IS NULL THEN p.avatar_url END,
           'is_public', COALESCE(p.is_public, false),
           'server', regexp_replace(r.origin, '^https?://', ''))
    FROM public.user_profiles AS p
    LEFT JOIN saker_fed.remote_people AS r ON r.shadow_user_id = p.id
   WHERE p.id = p_user;
$function$;

CREATE FUNCTION public.get_post_like_previews(p_post_ids uuid[])
RETURNS TABLE (post_id uuid, others_count integer, likers jsonb)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(cardinality(p_post_ids), 0) > 50 THEN
    RAISE EXCEPTION 'Too many posts' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT ids.id, COALESCE(shown.total, 0), COALESCE(shown.people, '[]'::jsonb)
    FROM (SELECT DISTINCT u.id FROM unnest(p_post_ids) AS u(id) WHERE u.id IS NOT NULL) AS ids
   CROSS JOIN LATERAL (
     SELECT max(top.total)::integer AS total,
            jsonb_agg(private.post_liker_card(top.user_id) ORDER BY top.place) AS people
       FROM (
         SELECT v.user_id,
                count(*) OVER () AS total,
                row_number() OVER (ORDER BY v.rank, v.liked_at DESC, v.user_id) AS place
           FROM private.post_visible_likers(_caller, ids.id) AS v
          WHERE v.rank > 0
          ORDER BY place
          LIMIT 3
       ) AS top
   ) AS shown
   WHERE public._can_view_post(_caller, ids.id);
END;
$function$;

-- The next page starts after the last row of the one before: pass its rank,
-- liked_at and user_id.
CREATE FUNCTION public.get_post_likers(
  p_post_id uuid,
  lim integer DEFAULT 30,
  after_rank integer DEFAULT NULL,
  after_liked_at timestamptz DEFAULT NULL,
  after_user_id uuid DEFAULT NULL
)
RETURNS TABLE (person jsonb, liked_at timestamptz, rank integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;
  IF NOT public._can_view_post(_caller, p_post_id) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT private.post_liker_card(page.user_id), page.liked_at, page.rank
    FROM (
      SELECT v.user_id, v.liked_at, v.rank
        FROM private.post_visible_likers(_caller, p_post_id) AS v
       WHERE after_rank IS NULL
          OR v.rank > after_rank
          OR (v.rank = after_rank AND v.liked_at < after_liked_at)
          OR (v.rank = after_rank AND v.liked_at = after_liked_at AND v.user_id > after_user_id)
       ORDER BY v.rank, v.liked_at DESC, v.user_id
       LIMIT LEAST(GREATEST(COALESCE(lim, 30), 1), 50)
    ) AS page
   ORDER BY page.rank, page.liked_at DESC, page.user_id;
END;
$function$;

REVOKE ALL ON FUNCTION private.post_visible_likers(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.post_liker_card(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_post_like_previews(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_post_likers(uuid, integer, integer, timestamptz, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_post_like_previews(uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_post_likers(uuid, integer, integer, timestamptz, uuid) TO authenticated;

COMMENT ON FUNCTION public.get_post_like_previews(uuid[]) IS
  'For up to 50 posts the caller can see: how many other people liked each one and up to three of them, people the caller follows first.';
COMMENT ON FUNCTION public.get_post_likers(uuid, integer, integer, timestamptz, uuid) IS
  'The people who liked a post the caller can see: the caller, then people the caller follows, then others, newest first.';

NOTIFY pgrst, 'reload schema';
COMMIT;
