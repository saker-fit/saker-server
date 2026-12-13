-- Migration: Food flagging + admin review system
-- Creates food_flags (immutable user reports), adds is_verified to food_cache,
-- and food_flag_reviews (admin/moderator state per barcode).

-- 1. Add is_verified column to food_cache
ALTER TABLE public.food_cache
  ADD COLUMN IF NOT EXISTS is_verified boolean NOT NULL DEFAULT false;

-- 2. Immutable user-submitted flags
CREATE TABLE IF NOT EXISTS public.food_flags (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  barcode     text NOT NULL,
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reason      text NOT NULL CHECK (char_length(reason) <= 500),
  details     text CHECK (details IS NULL OR char_length(details) <= 2000),
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.food_flags IS 'Immutable user-submitted flag reports on food barcode data. Never deleted — kept as evidence.';

CREATE INDEX idx_food_flags_barcode ON public.food_flags USING btree (barcode);
CREATE INDEX idx_food_flags_created_at ON public.food_flags USING btree (created_at DESC);

-- RLS: users can insert their own flags, service_role can read all
ALTER TABLE public.food_flags ENABLE ROW LEVEL SECURITY;

CREATE POLICY "ff_insert_own" ON public.food_flags
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "ff_select_own" ON public.food_flags
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- Service role bypasses RLS, so admin reads are unrestricted.

-- 3. Admin review-state table (one row per barcode)
CREATE TABLE IF NOT EXISTS public.food_flag_reviews (
  barcode      text PRIMARY KEY,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  reviewed_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at  timestamptz,
  notes        text CHECK (notes IS NULL OR char_length(notes) <= 5000),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.food_flag_reviews IS 'Admin moderator state for flagged food barcodes. One row per barcode.';

-- RLS: no public access at all — only service_role (admin backend)
ALTER TABLE public.food_flag_reviews ENABLE ROW LEVEL SECURITY;
-- No policies for authenticated — all access is via service_role which bypasses RLS.

-- Grants
GRANT SELECT, INSERT ON public.food_flags TO authenticated;
GRANT ALL ON public.food_flags TO service_role;
GRANT ALL ON public.food_flag_reviews TO service_role;
