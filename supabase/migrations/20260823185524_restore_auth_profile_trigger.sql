-- Restore the single Saker-owned trigger attached to Supabase's managed auth
-- schema. Schema-only dumps of public/private cannot include this dependency.
-- The definition was read from production project yhjrpgjglzzwgzvffjmv on
-- 2026-08-23.

BEGIN;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.create_user_profile_on_signup();

COMMIT;
