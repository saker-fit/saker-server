-- Social module switch (Settings > Modules > Social).
--
-- Off hides the Social tab, post-workout sharing and automatic Daily Baseline
-- posts in the app. It is a display preference only: it changes no post,
-- follower or visibility row, and no RLS policy reads it.
--
-- Additive and backward compatible: older clients never select or write the
-- column, and the default keeps every existing account on.
-- Table-level grants (authenticated: SELECT, INSERT, UPDATE) and the existing
-- owner-only RLS policies on user_settings already cover the new column.
BEGIN;

ALTER TABLE public.user_settings
  ADD COLUMN IF NOT EXISTS social_enabled boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.user_settings.social_enabled IS
  'Social module shown in the app (tab, sharing prompts, Daily Baseline posts). Display preference only.';

COMMIT;

NOTIFY pgrst, 'reload schema';
