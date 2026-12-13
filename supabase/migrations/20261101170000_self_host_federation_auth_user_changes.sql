-- The auth service could not delete an account that had ever enabled federation, or
-- ban one. Its changes to auth.users fire this trigger function, which ran as a role
-- with no access to the private schema, so the whole change was refused. Erasing an
-- account has to work, so the function now runs as its owner.
--
-- It can only run as a trigger, it takes no caller input, and its search_path is already
-- pinned. No other role can execute it directly.
BEGIN;
ALTER FUNCTION private.saker_federation_cancel_authority() SECURITY DEFINER;
REVOKE ALL ON FUNCTION private.saker_federation_cancel_authority() FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch;
COMMIT;
