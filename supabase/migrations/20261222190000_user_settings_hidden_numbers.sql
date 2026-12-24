-- Hide body weight or calories (Settings > Hidden numbers).
--
-- Display preferences only: logging, targets and the calorie estimate do not
-- read them, and neither does any RLS policy.
--
-- Additive and backward compatible: older clients never select or write the
-- columns, and the default shows everything as before. Table-level grants
-- (authenticated: SELECT, INSERT, UPDATE) and the owner-only RLS policies on
-- user_settings already cover the new columns. Until this is applied, the app
-- keeps the choice on the phone and sends it later.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.user_settings
  ADD COLUMN IF NOT EXISTS hide_body_weight boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS hide_calories boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.user_settings.hide_body_weight IS
  'The app does not show body weight. Display preference only.';
COMMENT ON COLUMN public.user_settings.hide_calories IS
  'The app does not show calories. Display preference only.';

COMMIT;

NOTIFY pgrst, 'reload schema';
