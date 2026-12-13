-- Forward only: per-person mutes for the social feeds.
--
-- A mute hides a person's posts from the caller's Following and All feeds
-- (get_social_feed, get_community_feed) without unfollowing or blocking them.
-- scope 'all' hides every post; scope 'daily' hides only Daily Baseline posts
-- ("Mute Daily Baseline" is per person). Muting is private to the muter: the
-- muted person is not told, their profile page (get_user_feed) and direct post
-- links (get_post_detail) still work, and nothing else reads this table.
--
-- Owner-only RLS: a caller can read, add and remove only their own mutes.
-- muter_id defaults to auth.uid(), so the app inserts {muted_id, scope}.
-- There is no UPDATE: changing scope is delete + insert.
--
-- get_muted_users() lists the caller's mutes with the muted person's public
-- identity (username, display name, avatar) for the Settings screen, hidden
-- across blocks and for suspended accounts.
BEGIN;

CREATE TABLE IF NOT EXISTS public.user_mutes (
  muter_id uuid NOT NULL DEFAULT auth.uid()
    REFERENCES auth.users (id) ON DELETE CASCADE,
  muted_id uuid NOT NULL
    REFERENCES auth.users (id) ON DELETE CASCADE,
  scope text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_mutes_pkey PRIMARY KEY (muter_id, muted_id, scope),
  CONSTRAINT user_mutes_scope_check CHECK (scope IN ('all', 'daily')),
  CONSTRAINT user_mutes_not_self CHECK (muter_id <> muted_id)
);

-- The primary key serves the muter's lookups; this one serves the cascade
-- when a muted account is deleted.
CREATE INDEX IF NOT EXISTS idx_user_mutes_muted_id
  ON public.user_mutes (muted_id);

COMMENT ON TABLE public.user_mutes IS
  'Private per-person feed mutes. scope all hides every post from the muter''s Following/All feeds; daily hides only Daily Baseline posts. Profile pages and post links are unaffected.';

ALTER TABLE public.user_mutes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_mutes_select_own ON public.user_mutes;
CREATE POLICY user_mutes_select_own
  ON public.user_mutes
  FOR SELECT
  TO authenticated
  USING (muter_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS user_mutes_insert_own ON public.user_mutes;
CREATE POLICY user_mutes_insert_own
  ON public.user_mutes
  FOR INSERT
  TO authenticated
  WITH CHECK (muter_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS user_mutes_delete_own ON public.user_mutes;
CREATE POLICY user_mutes_delete_own
  ON public.user_mutes
  FOR DELETE
  TO authenticated
  USING (muter_id = (SELECT auth.uid()));

REVOKE ALL ON TABLE public.user_mutes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.user_mutes TO authenticated;
GRANT ALL ON TABLE public.user_mutes TO service_role;

-- ---------------------------------------------------------------------------
-- get_muted_users: the caller's mutes with the muted person's identity.
-- SECURITY DEFINER because user_profiles only lets a caller read their own
-- row; it returns nothing but the caller's own mute rows. Identity follows
-- search_users: when a block exists in either direction, or the muted
-- account is socially suspended, username, display_name and avatar_url come
-- back NULL (muted_id, scope and created_at stay so the row can be unmuted).
-- Otherwise a blocked person could mute the blocker's id to read their
-- current identity.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_muted_users()
RETURNS TABLE (
  muted_id uuid,
  username text,
  display_name text,
  avatar_url text,
  scope text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _caller uuid := auth.uid();
BEGIN
  IF _caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    m.muted_id,
    CASE WHEN identity.visible THEN prof.username END,
    CASE WHEN identity.visible THEN prof.display_name END,
    CASE WHEN identity.visible THEN prof.avatar_url END,
    m.scope,
    m.created_at
  FROM public.user_mutes AS m
  LEFT JOIN public.user_profiles AS prof ON prof.id = m.muted_id
  CROSS JOIN LATERAL (
    SELECT
      NOT EXISTS (
        SELECT 1
          FROM public.user_blocks AS b
         WHERE (b.blocker_id = _caller AND b.blocked_id = m.muted_id)
            OR (b.blocker_id = m.muted_id AND b.blocked_id = _caller)
      )
      AND NOT public._is_user_socially_suspended(m.muted_id) AS visible
  ) AS identity
  WHERE m.muter_id = _caller
  ORDER BY m.created_at DESC, m.muted_id, m.scope;
END;
$function$;

COMMENT ON FUNCTION public.get_muted_users() IS
  'The caller''s own mutes with the muted person''s username, display name and avatar; identity is NULL across a block in either direction or for a socially suspended account.';

REVOKE ALL ON FUNCTION public.get_muted_users() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_muted_users() TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
