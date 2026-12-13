-- Account deletion removes the user's link to shared food data.
--
-- Owner decision, November 20, 2026 (docs/release/DATA_INVENTORY.md, G7):
-- after deletion no row may keep the user's id. The shared barcode entries in
-- public.food_cache stay for everyone else who scans them, so deletion clears
-- the id instead of deleting the foods:
--   * public.food_cache.created_by          -> NULL
--   * public.food_cache_contribution_events -> the user's rows are deleted
--     when the table exists. It comes from the legacy root script
--     supabase_v91_food_cache_manual_contribution_isolation.sql, which is not
--     in this migration history and not in production (checked November 20,
--     2026), so the function and the backfill skip it when it is absent.
--   * public.food_flags.user_id             -> NULL (the report stays as
--   * public.food_cache_flags.user_id       -> NULL  anonymous evidence)
--
-- Auto-quarantine sums food_cache_flags.flag_weight per barcode and the admin
-- summary counts food_flags rows, so neither depends on the reporter id.
-- Clients still cannot insert a flag without their own id: the insert
-- policies require auth.uid() = user_id, which a NULL never satisfies.
--
-- The banned-word trigger on food_cache now fires only when the name or brand
-- changes. Before, any update re-checked the text, so clearing created_by on a
-- food whose name matches a word added to banned_words later would have
-- failed, and with it the account deletion.
--
-- Backfill: rows left by accounts deleted before this migration are unlinked
-- the same way.

BEGIN;

ALTER TABLE public.food_flags ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.food_cache_flags ALTER COLUMN user_id DROP NOT NULL;

COMMENT ON TABLE public.food_flags IS
  'User-submitted flag reports on food barcode data, kept as evidence. '
  'user_id is cleared (NULL) when the reporting account is deleted.';
COMMENT ON COLUMN public.food_cache_flags.user_id IS
  'Reporter; cleared (NULL) when the reporting account is deleted.';
COMMENT ON COLUMN public.food_cache.created_by IS
  'Contributor; cleared (NULL) when the contributing account is deleted. '
  'The shared entry stays for other users.';

DROP TRIGGER IF EXISTS trg_vulgarity_food_cache ON public.food_cache;
CREATE TRIGGER trg_vulgarity_food_cache
  BEFORE INSERT OR UPDATE OF name, brand ON public.food_cache
  FOR EACH ROW EXECUTE FUNCTION public._check_vulgarity();

CREATE OR REPLACE FUNCTION private.saker_unlink_account_food_data(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_cache integer;
  v_events integer;
  v_flags integer;
  v_cache_flags integer;
  v_events_table regclass;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required.' USING ERRCODE = '22004';
  END IF;

  UPDATE public.food_cache SET created_by = NULL WHERE created_by = p_user_id;
  GET DIAGNOSTICS v_cache = ROW_COUNT;

  -- The legacy contribution log exists only where supabase_v91 ran (not in
  -- production), so the statement is built from the resolved table: a
  -- constant string would make the schema lint check a missing relation.
  v_events := 0;
  v_events_table := pg_catalog.to_regclass('public.food_cache_contribution_events');
  IF v_events_table IS NOT NULL THEN
    EXECUTE pg_catalog.format('DELETE FROM %s WHERE user_id = $1', v_events_table)
      USING p_user_id;
    GET DIAGNOSTICS v_events = ROW_COUNT;
  END IF;

  UPDATE public.food_flags SET user_id = NULL WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_flags = ROW_COUNT;

  UPDATE public.food_cache_flags SET user_id = NULL WHERE user_id = p_user_id;
  GET DIAGNOSTICS v_cache_flags = ROW_COUNT;

  RETURN jsonb_build_object(
    'food_cache_unlinked', v_cache,
    'food_cache_contribution_events_deleted', v_events,
    'food_flags_unlinked', v_flags,
    'food_cache_flags_unlinked', v_cache_flags
  );
END;
$function$;

ALTER FUNCTION private.saker_unlink_account_food_data(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.saker_unlink_account_food_data(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.saker_unlink_account_food_data(uuid)
  TO service_role;
COMMENT ON FUNCTION private.saker_unlink_account_food_data(uuid) IS
  'Account deletion: clears the user id from shared food contributions and '
  'food reports and deletes the contribution log. Service only.';

-- Same composition as 20261111120100_progression_engine.sql plus the food
-- unlink, which runs before the core so its counts land in the result.
CREATE OR REPLACE FUNCTION public.delete_account_owned_data(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
 v_progression jsonb;
 v_food jsonb;
 v_result jsonb;
BEGIN
 PERFORM 1 FROM auth.users AS account WHERE account.id=p_user_id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones t JOIN private.saker_publication_actors a ON a.actor_id=t.local_actor WHERE a.owner_id=p_user_id)
  AND EXISTS(SELECT 1 FROM private.saker_federation_jobs j JOIN private.saker_publication_actors a ON a.actor_id=j.local_actor WHERE a.owner_id=p_user_id AND j.state IN('queued','leased'))THEN
  RAISE EXCEPTION 'Federation erasure is still delivering its tombstones.' USING ERRCODE='55000';
 END IF;
 LOCK TABLE public.weight_logs,public.water_logs IN SHARE ROW EXCLUSIVE MODE;
 PERFORM private.saker_planner_lock_tables();
 LOCK TABLE public.custom_foods,public.recipes,public.nutrition_goal_plans,
  public.nutrition_goal_preferences,public.food_logs,public.fasting_sessions,
  public.library_favorites,public.recipe_ingredients,public.nutrition_goal_targets,
  public.nutrition_checkins,public.tdee_excluded_days IN SHARE ROW EXCLUSIVE MODE;
 PERFORM private.saker_publication_purge_reports(p_user_id);
 PERFORM private.saker_actor_card_purge(p_user_id);
 v_progression := private.progression_purge_user(p_user_id);
 v_food := private.saker_unlink_account_food_data(p_user_id);
 v_result := private.saker_sync_delete_account_owned_data_core(p_user_id);
 -- Source deletes above may have re-enqueued (or recorded a failed
 -- enqueue); drop those rows again.
 DELETE FROM private.progression_recompute_queue WHERE user_id = p_user_id;
 DELETE FROM private.progression_enqueue_misses WHERE user_id = p_user_id;
 IF jsonb_typeof(v_result) = 'object' THEN
  RETURN v_result || jsonb_build_object('progression', v_progression, 'shared_food', v_food);
 END IF;
 RETURN v_result;
END $$;
ALTER FUNCTION public.delete_account_owned_data(uuid)OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_account_owned_data(uuid)FROM PUBLIC,anon,authenticated,saker_publication_executor,saker_federation_executor,saker_federation_dispatch;
GRANT EXECUTE ON FUNCTION public.delete_account_owned_data(uuid)TO service_role;

-- Backfill: unlink what accounts deleted before this migration left behind.
UPDATE public.food_cache AS fc
   SET created_by = NULL
 WHERE fc.created_by IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = fc.created_by);
DO $backfill_events$
BEGIN
  IF pg_catalog.to_regclass('public.food_cache_contribution_events') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.food_cache_contribution_events AS e
              WHERE NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = e.user_id)';
  END IF;
END
$backfill_events$;
UPDATE public.food_flags AS f
   SET user_id = NULL
 WHERE f.user_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = f.user_id);
UPDATE public.food_cache_flags AS f
   SET user_id = NULL
 WHERE f.user_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = f.user_id);

NOTIFY pgrst, 'reload schema';

COMMIT;
