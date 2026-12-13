-- Restore legacy timestamp dedupe while allowing the existing authenticated,
-- server-mediated UUID protocol to retain distinct records at one instant.
-- The preceding disposable draft migration remains immutable. No legacy row
-- is deleted or relabelled; all existing rows default to legacy identity mode.
BEGIN;
LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE public.weight_logs ADD COLUMN sync_uuid_identity boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.weight_logs.sync_uuid_identity IS
  'Server-derived UUID write identity mode. Read-only to clients; not proof of device provenance or independently verified fitness data.';

CREATE FUNCTION private.saker_weight_uuid_write_mode()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
DECLARE
  -- Only the current reviewed UUID command writer runs as postgres while
  -- carrying an authenticated owner. A direct legacy REST write runs as
  -- authenticated; client JSON, user_metadata and custom GUCs cannot set this.
  declared_uuid boolean := current_user = 'postgres'
    AND auth.uid() IS NOT NULL AND auth.uid() = NEW.user_id
    AND NEW.sync_id IS NOT NULL;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.sync_uuid_identity AND NOT declared_uuid THEN
      RAISE EXCEPTION 'Weight UUID identity mode is server-derived.' USING ERRCODE = '42501';
    END IF;
    NEW.sync_uuid_identity := declared_uuid;
  ELSE
    IF NEW.sync_uuid_identity IS DISTINCT FROM OLD.sync_uuid_identity AND NOT declared_uuid THEN
      RAISE EXCEPTION 'Weight UUID identity mode is read-only.' USING ERRCODE = '42501';
    END IF;
    NEW.sync_uuid_identity := OLD.sync_uuid_identity OR declared_uuid;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION private.saker_weight_uuid_write_mode() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.saker_weight_uuid_write_mode() FROM PUBLIC, anon, authenticated, service_role;

-- This invoker trigger runs before the existing SECURITY DEFINER preparation
-- trigger, preserving the write statement's actual effective database role.
CREATE TRIGGER aa_saker_weight_uuid_write_mode
BEFORE INSERT OR UPDATE ON public.weight_logs
FOR EACH ROW EXECUTE FUNCTION private.saker_weight_uuid_write_mode();

DROP INDEX public.idx_weight_logs_hc_dedup;
CREATE UNIQUE INDEX idx_weight_logs_hc_dedup ON public.weight_logs (user_id, logged_at)
  WHERE log_source = 'health_connect' AND NOT sync_uuid_identity;
COMMENT ON INDEX public.idx_weight_logs_hc_dedup IS
  'Legacy Health Connect timestamp dedupe. Server-mediated UUID writes retain owner/sync UUID identity and immutable receipts instead.';
CREATE INDEX weight_logs_health_timestamp_lookup ON public.weight_logs (user_id, logged_at)
  WHERE log_source = 'health_connect';

NOTIFY pgrst, 'reload schema';
COMMIT;
