-- Forward only: Saker Pro badge (cost plan package 1-C, on 20261121100000_pro_entitlements).
--
-- A "Pro" badge next to a subscriber's name. The server decides who shows it:
--   * the account is Pro now (private.saker_has_pro: active and before
--     coalesce(grace_until, expires_at)), so it disappears when a subscription lapses after
--     its grace period;
--   * the account has not hidden it (user_settings.show_pro_badge, on by default);
--   * the caller may see the account: the caller is that account, or
--     private._can_see_user(caller, account) holds (target not socially suspended, no block
--     either way, and the account is public or the caller has an accepted follow). This is the
--     same rule get_user_profile and search_users apply, at its 20261114130000 definition.
-- No client can make an account appear Pro: entitlements stay writable only by the Saker API
-- role, and the client-writable setting can only hide the badge.
--
-- public.get_pro_badges(user_ids uuid[]) RETURNS TABLE (user_id uuid)
--   * one batch read for every name on screen; returns only the ids that show a badge, so a
--     non-Pro, hidden, private or blocked account all look the same (absent);
--   * signed-in callers only (42501 without auth.uid()); at most 200 ids (22023 above that);
--     null entries and duplicates are ignored;
--   * ids are de-duplicated first, then filtered by visibility and the hide setting, and only
--     the survivors reach private.saker_has_pro (MATERIALIZED stages), so neither repeated ids
--     nor timing reveal whether a hidden or invisible account is Pro;
--   * SECURITY DEFINER, search_path ''; EXECUTE for authenticated only.
--
-- user_settings.show_pro_badge boolean NOT NULL DEFAULT true
--   * owner-only through the existing user_settings policies (select/insert/update require
--     auth.uid() = user_id) and table grants (authenticated: SELECT, INSERT, UPDATE); nobody
--     else can read it. get_pro_badges reads it inside the definer function and reveals only
--     the combined answer.
--
-- Account data: the column is erased with the user_settings row (delete-account) and carried
-- by any owner export of user_settings. Entitlements are unchanged.
--
-- Additive and backward compatible: older app builds never call get_pro_badges or name the
-- column, and the default keeps every badge visible.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.user_settings
  ADD COLUMN IF NOT EXISTS show_pro_badge boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.user_settings.show_pro_badge IS
  'Saker Pro badge shown to others when the account is Pro (get_pro_badges). Owner-only; false hides it. It cannot grant a badge.';

CREATE FUNCTION public.get_pro_badges(user_ids uuid[])
RETURNS TABLE (user_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Not authenticated.' USING ERRCODE = '42501';
  END IF;
  IF user_ids IS NULL OR pg_catalog.cardinality(user_ids) = 0 THEN
    RETURN;
  END IF;
  IF pg_catalog.cardinality(user_ids) > 200 THEN
    RAISE EXCEPTION 'At most 200 accounts per call.' USING ERRCODE = '22023';
  END IF;

  -- Staged so the planner cannot reorder it (no timing oracle on entitlements):
  --   1. distinct, non-null ids, so a repeated id is checked once;
  --   2. only ids the caller may see and whose owner has not hidden the badge;
  --   3. the entitlement check last, for those ids only. A hidden or invisible account
  --      therefore takes the same path as a non-Pro one and never reaches saker_has_pro.
  RETURN QUERY
  WITH requested AS MATERIALIZED (
    SELECT DISTINCT asked.id
      FROM pg_catalog.unnest(user_ids) AS asked(id)
     WHERE asked.id IS NOT NULL
  ),
  shown AS MATERIALIZED (
    SELECT requested.id
      FROM requested
     WHERE (requested.id = v_caller OR private._can_see_user(v_caller, requested.id))
       AND NOT EXISTS (
         SELECT 1
           FROM public.user_settings AS settings
          WHERE settings.id = requested.id
            AND settings.show_pro_badge = false)
  )
  SELECT shown.id
    FROM shown
   WHERE private.saker_has_pro(shown.id);
END;
$function$;

REVOKE ALL ON FUNCTION public.get_pro_badges(uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_pro_badges(uuid[]) TO authenticated;

COMMENT ON FUNCTION public.get_pro_badges(uuid[]) IS
  'Saker Pro badge: the ids among user_ids (at most 200) that are Pro now (private.saker_has_pro), have not hidden the badge (user_settings.show_pro_badge) and that the caller may see (self, or private._can_see_user). Signed-in callers only.';

DO $postcheck$
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.get_pro_badges(uuid[])', 'EXECUTE')
     OR has_function_privilege('anon', 'public.get_pro_badges(uuid[])', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.get_pro_badges(uuid[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.saker_has_pro(uuid)', 'EXECUTE')
     OR NOT (SELECT p.prosecdef AND p.proconfig @> ARRAY['search_path=""']
               FROM pg_catalog.pg_proc AS p
              WHERE p.oid = 'public.get_pro_badges(uuid[])'::regprocedure)
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute AS a
                     WHERE a.attrelid = 'public.user_settings'::regclass
                       AND a.attname = 'show_pro_badge' AND a.attnotnull AND NOT a.attisdropped)
     OR NOT (SELECT c.relrowsecurity FROM pg_catalog.pg_class AS c
              WHERE c.oid = 'public.user_settings'::regclass) THEN
    RAISE EXCEPTION 'pro badge grants, function or setting column are wrong';
  END IF;
END
$postcheck$;

NOTIFY pgrst, 'reload schema';
COMMIT;
