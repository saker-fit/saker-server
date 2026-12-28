-- Forward only: nobody can use an insert to ask about another person's activities.
--
-- Triggers that skip duplicates look at the stored activities of the person named in the new row,
-- and run before the row security check. A row for someone else was refused either way, but a
-- skipped one gave no error, which told the sender that the person had an activity at that time.
-- This check runs first ("a_" sorts before their names) and gives the same refusal every time.
--
-- Only a direct insert by a signed-in client is checked: it is not SECURITY DEFINER, so inside
-- Saker's own functions current_user is their owner. No table, policy or stored row changes.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION private.health_activity_owner_first()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $function$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND NEW.user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'new row violates row-level security policy for table "health_activities"'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.health_activity_owner_first() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER a_health_activity_owner_first
  BEFORE INSERT ON public.health_activities
  FOR EACH ROW EXECUTE FUNCTION private.health_activity_owner_first();

COMMIT;
