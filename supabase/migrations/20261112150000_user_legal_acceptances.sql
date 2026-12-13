-- Recorded Terms of Service / Privacy Policy acceptance (with the 13+ age
-- statement) for each account.
--
-- The sign-up form states "By creating an account you confirm you're 13 or
-- older and agree to the Terms of Service and Privacy Policy". The app writes
-- one row per (document, version) on the first signed-in start after that
-- sign-up. The row is evidence, not an access control: nothing reads it to
-- decide what an account may do.
--
-- Append-only for clients:
--   * authenticated may SELECT its own rows and INSERT only the document and
--     version columns. user_id comes from the auth.uid() default and
--     accepted_at from now(), so a client cannot set either.
--   * no UPDATE or DELETE grant or policy exists for clients.
--   * the (user_id, document, version) unique index makes a retried insert a
--     harmless 23505 the app treats as already recorded.
-- Rows are erased with the account by ON DELETE CASCADE from auth.users
-- (delete-account removes the auth user after delete_account_owned_data).
-- The same account fence as every other app table applies
-- (20261107120001_secure_connect_ai_reliability.sql).
--
-- Additive: older app builds never touch the table, and the app tolerates the
-- table being absent (older or self-hosted schemas).
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE public.user_legal_acceptances (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL DEFAULT auth.uid()
    REFERENCES auth.users (id) ON DELETE CASCADE,
  document text NOT NULL
    CONSTRAINT user_legal_acceptances_document_check
    CHECK (document ~ '^[a-z0-9_]{1,64}$'),
  version text NOT NULL
    CONSTRAINT user_legal_acceptances_version_check
    CHECK (version ~ '^[A-Za-z0-9._-]{1,32}$'),
  accepted_at timestamptz NOT NULL DEFAULT now()
);

-- Leading user_id column also serves the owner lookup.
CREATE UNIQUE INDEX user_legal_acceptances_user_document_version_key
  ON public.user_legal_acceptances (user_id, document, version);

ALTER TABLE public.user_legal_acceptances ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_legal_acceptances FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_legal_acceptances TO authenticated;
GRANT INSERT (document, version) ON TABLE public.user_legal_acceptances TO authenticated;
GRANT ALL ON TABLE public.user_legal_acceptances TO service_role;

CREATE POLICY user_legal_acceptances_select_own
  ON public.user_legal_acceptances
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY user_legal_acceptances_insert_own
  ON public.user_legal_acceptances
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id);

CREATE POLICY saker_live_account ON public.user_legal_acceptances
  AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT public.saker_account_access_allowed()))
  WITH CHECK ((SELECT public.saker_account_access_allowed()));

CREATE TRIGGER a_saker_account_write_barrier
  BEFORE INSERT OR UPDATE OR DELETE ON public.user_legal_acceptances
  FOR EACH ROW EXECUTE FUNCTION private.saker_authenticated_write_barrier();

COMMENT ON TABLE public.user_legal_acceptances IS
  'Append-only record of each account accepting a legal document version '
  '(terms_privacy_age13 = Terms of Service + Privacy Policy + 13 or older). '
  'Clients insert (document, version) only; user and time come from defaults.';
COMMENT ON COLUMN public.user_legal_acceptances.document IS
  'Stable document key, for example terms_privacy_age13.';
COMMENT ON COLUMN public.user_legal_acceptances.version IS
  'Document version the account accepted, for example 2026-11-04.';

COMMIT;

NOTIFY pgrst, 'reload schema';
