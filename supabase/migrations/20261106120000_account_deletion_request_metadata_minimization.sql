-- Account deletion records no longer keep the requester's IP address or user
-- agent (privacy finding P14). The record that a deletion was requested and
-- completed stays, keyed by account ID, so the deletion can still be shown to
-- have happened.
--
-- The delete-account Edge Function stops sending these fields. This trigger
-- strips them anyway, so an older deployed function version cannot store them,
-- and the UPDATE scrubs rows written before this change.

BEGIN;

CREATE OR REPLACE FUNCTION public.account_deletion_requests_strip_client_identity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.request_metadata := NEW.request_metadata - 'client_ip' - 'user_agent';
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.account_deletion_requests_strip_client_identity() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.account_deletion_requests_strip_client_identity() FROM anon, authenticated;

COMMENT ON FUNCTION public.account_deletion_requests_strip_client_identity() IS
  'Removes client_ip and user_agent from account deletion request metadata (privacy finding P14).';

DROP TRIGGER IF EXISTS trg_account_deletion_requests_strip_client_identity
  ON public.account_deletion_requests;

CREATE TRIGGER trg_account_deletion_requests_strip_client_identity
  BEFORE INSERT OR UPDATE OF request_metadata ON public.account_deletion_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.account_deletion_requests_strip_client_identity();

UPDATE public.account_deletion_requests
SET request_metadata = request_metadata - 'client_ip' - 'user_agent'
WHERE request_metadata ?| ARRAY['client_ip', 'user_agent'];

COMMIT;
