-- Keep account deletion and nutrition sync in the same table-lock order.
-- Forward-only correction; production/staging deployment remains gated.
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $preflight$ BEGIN
  IF public.saker_sync_contract_version() <> 3 THEN
    RAISE EXCEPTION 'Nutrition cleanup barriers require contract 3.';
  END IF;
END; $preflight$;

CREATE OR REPLACE FUNCTION public.delete_account_owned_data(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  -- Preserve the existing account-lifetime barrier and idempotent missing-user
  -- cleanup. Sync for this account finishes before deletion can start.
  PERFORM 1 FROM auth.users AS account WHERE account.id = p_user_id FOR UPDATE;

  -- Different accounts still share relation locks. The legacy core deletes
  -- fasting before food/custom-food, whereas legacy parent cascades require
  -- nutrition pushes to lock the parents first. Pre-acquire exactly the push
  -- barriers before entering the core so neither path can hold the other's
  -- later relation lock. Plain reads remain available.
  LOCK TABLE public.custom_foods,public.recipes,public.nutrition_goal_plans,
    public.nutrition_goal_preferences,public.food_logs,public.fasting_sessions,
    public.library_favorites,public.recipe_ingredients,public.nutrition_goal_targets,
    public.nutrition_checkins,public.tdee_excluded_days IN SHARE ROW EXCLUSIVE MODE;

  RETURN private.saker_sync_delete_account_owned_data_core(p_user_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.delete_account_owned_data(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.delete_account_owned_data(uuid) TO service_role;
COMMENT ON FUNCTION public.delete_account_owned_data(uuid) IS
  'Service-role cleanup serialized against account sync and global nutrition table barriers.';
COMMIT;
