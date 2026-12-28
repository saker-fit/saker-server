-- Forward only. Nobody but an admin can add an authenticator app yet.
--
-- The app and the website offer authenticator apps to admins only (/ops/mfa), but Supabase Auth takes
-- them from any signed-in account. Once an account has one, Auth asks for its code before a new
-- password or email address, and the member has no screen to give it on.
--
-- What this does
--   A trigger on auth.mfa_factors refuses the first right code of a new app for everyone without the
--   admin role. Auth then answers with a general error and adds nothing.
--   Apps that people without the admin role have today are removed: no screen could have made them.
--   A NOTICE says how many, so an operator sees it when this runs.
--
-- Nothing changes for the app (any version), the website or an admin, on Saker Cloud or on a
-- self-hosted server. The update with two-step sign-in (20261231140000) replaces the function and
-- keeps the trigger.
--
-- Undo: hosted Supabase may not let postgres drop the trigger. Replace the function's body with
-- RETURN COALESCE(NEW, OLD).
-- Test: scripts/release/supabase_member_authenticator_guard_matrix.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $needs$
BEGIN
  IF NOT has_table_privilege('auth.mfa_factors', 'TRIGGER') OR NOT has_table_privilege('auth.mfa_factors', 'DELETE') THEN
    RAISE EXCEPTION '% may not watch or remove authenticator apps here', current_user;
  END IF;
END;
$needs$;

CREATE FUNCTION private.two_step_app_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status::text <> 'verified' AND NEW.status::text = 'verified'
       AND NOT EXISTS (SELECT 1 FROM public.user_roles AS r WHERE r.user_id = NEW.user_id AND r.role = 'admin') THEN
      RAISE EXCEPTION 'Authenticator apps are not available for this account.' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$function$;
REVOKE ALL ON FUNCTION private.two_step_app_changed() FROM PUBLIC, anon, authenticated, service_role, saker_semantic;

-- No column list or WHEN: those would block Auth's own changes to its table.
CREATE TRIGGER saker_two_step_app_changed BEFORE UPDATE OR DELETE ON auth.mfa_factors
  FOR EACH ROW EXECUTE FUNCTION private.two_step_app_changed();

-- After the trigger, so that none can be added in between.
DO $remove$
DECLARE
  v_removed integer;
  v_people integer;
  v_in_use integer;
BEGIN
  WITH gone AS (
    DELETE FROM auth.mfa_factors AS f
     WHERE NOT EXISTS (SELECT 1 FROM public.user_roles AS r WHERE r.user_id = f.user_id AND r.role = 'admin')
    RETURNING f.user_id, f.status::text AS status
  )
  SELECT count(*), count(DISTINCT user_id), count(*) FILTER (WHERE status = 'verified') INTO v_removed, v_people, v_in_use FROM gone;
  IF v_removed > 0 THEN
    RAISE NOTICE 'Removed % authenticator app(s) of % account(s) without the admin role; % had been in use.', v_removed, v_people, v_in_use;
  END IF;
END;
$remove$;

COMMIT;
