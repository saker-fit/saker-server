-- Accept 'intersex' in user_profiles.sex.
--
-- The app has offered an Intersex choice in onboarding and in Settings, and
-- UserProfile.sexDisplay, the TDEE engines (lib/services/expenditure) and
-- energy_density all handle it (they average the male and female results, as
-- for 'other' and 'prefer_not_to_say'). The baseline check constraint allowed
-- only male/female/other/prefer_not_to_say, so saving Intersex failed.
--
-- Widening only: every existing value stays valid, NULL stays allowed, and no
-- SQL function branches on sex. NOT VALID + VALIDATE keeps the strong lock
-- short; validation runs under SHARE UPDATE EXCLUSIVE.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.user_profiles
  DROP CONSTRAINT IF EXISTS user_profiles_sex_check;

ALTER TABLE public.user_profiles
  ADD CONSTRAINT user_profiles_sex_check
  CHECK (sex = ANY (ARRAY[
    'male'::text,
    'female'::text,
    'other'::text,
    'prefer_not_to_say'::text,
    'intersex'::text
  ])) NOT VALID;

ALTER TABLE public.user_profiles
  VALIDATE CONSTRAINT user_profiles_sex_check;

COMMIT;
