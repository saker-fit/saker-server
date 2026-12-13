// The Terms statement on the sign-up form: "By creating an account you
// confirm you're 13 or older and agree to the Terms of Service and Privacy
// Policy".
//
// These two values MUST match the Saker app's
// sakerpro-android lib/services/legal_acceptance.dart (`LegalAcceptance`).
// The database trigger `create_user_profile_on_signup` (app migration
// 20261112160000_signup_records_terms_acceptance.sql) reads them from sign-up
// user metadata and records one public.user_legal_acceptances row with server
// time. The version must match ^[A-Za-z0-9._-]{1,32}$ or nothing is recorded.
export const TERMS_DOCUMENT = "terms_privacy_age13";
export const TERMS_VERSION = "tos-2026-03-11.pp-2026-11-06";

/** Sign-up `data` (Supabase user metadata) the trigger reads. */
export const TERMS_SIGNUP_METADATA = {
  terms_document: TERMS_DOCUMENT,
  terms_version: TERMS_VERSION,
} as const;
