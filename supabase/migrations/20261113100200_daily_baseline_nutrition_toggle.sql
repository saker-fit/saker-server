-- Forward only: author switch for nutrition on Daily Baseline posts.
--
-- user_settings.daily_baseline_nutrition_enabled (default true) lets an
-- author keep calories eaten off their Daily Baseline posts. When it is
-- false, the feed RPCs return NULL total_calories for that author's daily
-- posts and get_post_detail returns no nutrition section (see
-- 20261113100300_social_feed_mutes_titles_burned.sql). The existing
-- privacy_settings.show_nutrition audience check still applies on top.
--
-- Additive and backward compatible: older clients never select or write the
-- column, and the default keeps every existing account sharing as today.
-- Table-level grants (authenticated: SELECT, INSERT, UPDATE) and the existing
-- owner-only RLS policies on user_settings already cover the new column.
BEGIN;

ALTER TABLE public.user_settings
  ADD COLUMN IF NOT EXISTS daily_baseline_nutrition_enabled boolean
    NOT NULL DEFAULT true;

COMMENT ON COLUMN public.user_settings.daily_baseline_nutrition_enabled IS
  'Author choice: show calories eaten / nutrition on their Daily Baseline posts. False hides it from every viewer.';

COMMIT;

NOTIFY pgrst, 'reload schema';
