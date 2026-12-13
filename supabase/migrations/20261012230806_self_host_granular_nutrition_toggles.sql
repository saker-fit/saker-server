-- Forward restoration of root v112's client contract omitted by the normalized
-- production-derived baseline. Local self-host package verification only; this
-- file does not authorize a hosted/production migration or routing activation.
BEGIN;

ALTER TABLE public.user_settings
  ADD COLUMN IF NOT EXISTS food_logging_enabled boolean,
  ADD COLUMN IF NOT EXISTS hydration_logging_enabled boolean,
  ADD COLUMN IF NOT EXISTS fasting_enabled boolean;

UPDATE public.user_settings SET
  food_logging_enabled = coalesce(food_logging_enabled, nutrition_module_enabled, true),
  hydration_logging_enabled = coalesce(hydration_logging_enabled, nutrition_module_enabled, true),
  fasting_enabled = coalesce(fasting_enabled, nutrition_module_enabled, true);

ALTER TABLE public.user_settings
  ALTER COLUMN food_logging_enabled SET DEFAULT true,
  ALTER COLUMN hydration_logging_enabled SET DEFAULT true,
  ALTER COLUMN fasting_enabled SET DEFAULT true,
  ALTER COLUMN food_logging_enabled SET NOT NULL,
  ALTER COLUMN hydration_logging_enabled SET NOT NULL,
  ALTER COLUMN fasting_enabled SET NOT NULL;

CREATE OR REPLACE FUNCTION public.sync_user_settings_nutrition_toggles()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  granular_changed boolean;
  legacy_changed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- A legacy client inserts only the aggregate, leaving the new defaults on.
    IF NEW.nutrition_module_enabled = false
       AND NEW.food_logging_enabled = true
       AND NEW.hydration_logging_enabled = true
       AND NEW.fasting_enabled = true THEN
      NEW.food_logging_enabled := false;
      NEW.hydration_logging_enabled := false;
      NEW.fasting_enabled := false;
    END IF;
  ELSE
    granular_changed :=
      NEW.food_logging_enabled IS DISTINCT FROM OLD.food_logging_enabled
      OR NEW.hydration_logging_enabled IS DISTINCT FROM OLD.hydration_logging_enabled
      OR NEW.fasting_enabled IS DISTINCT FROM OLD.fasting_enabled;
    legacy_changed := NEW.nutrition_module_enabled IS DISTINCT FROM OLD.nutrition_module_enabled;
    IF legacy_changed AND NOT granular_changed THEN
      NEW.food_logging_enabled := NEW.nutrition_module_enabled;
      NEW.hydration_logging_enabled := NEW.nutrition_module_enabled;
      NEW.fasting_enabled := NEW.nutrition_module_enabled;
    END IF;
  END IF;
  NEW.nutrition_module_enabled := NEW.food_logging_enabled
    OR NEW.hydration_logging_enabled OR NEW.fasting_enabled;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS sync_user_settings_nutrition_toggles ON public.user_settings;
CREATE TRIGGER sync_user_settings_nutrition_toggles
  BEFORE INSERT OR UPDATE ON public.user_settings
  FOR EACH ROW EXECUTE FUNCTION public.sync_user_settings_nutrition_toggles();

-- A trigger-only invoker function performs no independent table access. Existing
-- auth.uid() defaults, id=user_id constraint and owner USING/WITH CHECK policies
-- retain authorization. The creator installs the trigger; clients cannot call
-- this implementation helper as a Data API RPC.
REVOKE ALL ON FUNCTION public.sync_user_settings_nutrition_toggles() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_user_settings_nutrition_toggles() TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.user_settings TO authenticated;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;

COMMENT ON COLUMN public.user_settings.food_logging_enabled IS 'Owner-scoped food logging visibility; canonical granular preference.';
COMMENT ON COLUMN public.user_settings.hydration_logging_enabled IS 'Owner-scoped hydration logging visibility; canonical granular preference.';
COMMENT ON COLUMN public.user_settings.fasting_enabled IS 'Owner-scoped fasting visibility; canonical granular preference.';
COMMENT ON FUNCTION public.sync_user_settings_nutrition_toggles() IS
  'Trigger-only invoker preserving legacy aggregate and granular logging compatibility; no caller ownership override.';

NOTIFY pgrst, 'reload schema';
COMMIT;
