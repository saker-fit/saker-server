BEGIN;

CREATE TABLE private.saker_ai_credential_epochs (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  changed_at timestamptz NOT NULL
);
ALTER TABLE private.saker_ai_credential_epochs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_ai_credential_epochs FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
COMMENT ON TABLE private.saker_ai_credential_epochs IS
  'Latest actual credential-change transaction time, used only to require fresh primary authentication for creating new AI grants. No password hashes/tokens retained.';

CREATE FUNCTION private.saker_ai_primary_assurance(p_user uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
DECLARE sid text:=auth.jwt()->>'session_id'; epoch timestamptz;
BEGIN
  -- Trusted direct SQL fixtures are distinct from the authenticated gateways.
  IF session_user IN ('postgres','supabase_admin') THEN RETURN true; END IF;
  SELECT changed_at INTO epoch FROM private.saker_ai_credential_epochs WHERE user_id=p_user;
  IF epoch IS NULL THEN RETURN true; END IF;
  IF sid IS NULL OR sid !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RETURN false; END IF;
  RETURN EXISTS(SELECT 1 FROM auth.sessions WHERE id=sid::uuid AND user_id=p_user
    AND created_at>=epoch AND (not_after IS NULL OR not_after>clock_timestamp()));
END; $function$;
REVOKE ALL ON FUNCTION private.saker_ai_primary_assurance(uuid) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;

-- Auth owns the credential columns. No password hash/token is retained or emitted.
-- A provider rehash changes the opaque hash and conservatively revokes grants too.
CREATE FUNCTION private.saker_revoke_ai_grants_on_auth_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  INSERT INTO private.saker_ai_credential_epochs(user_id,changed_at) VALUES(NEW.id,transaction_timestamp())
    ON CONFLICT(user_id) DO UPDATE SET changed_at=greatest(private.saker_ai_credential_epochs.changed_at,excluded.changed_at);
  UPDATE private.ai_connections SET revoked_at=clock_timestamp()
    WHERE user_id=NEW.id AND revoked_at IS NULL;
  RETURN NEW;
END; $function$;
REVOKE ALL ON FUNCTION private.saker_revoke_ai_grants_on_auth_change()
  FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
CREATE TRIGGER saker_revoke_ai_grants_on_auth_change
  AFTER UPDATE OF encrypted_password,email ON auth.users FOR EACH ROW
  WHEN (OLD.encrypted_password IS DISTINCT FROM NEW.encrypted_password OR OLD.email IS DISTINCT FROM NEW.email)
  EXECUTE FUNCTION private.saker_revoke_ai_grants_on_auth_change();
COMMENT ON FUNCTION private.saker_revoke_ai_grants_on_auth_change() IS
  'Revoke this owner''s live AI grants after a genuine Auth password hash or current email change. No metadata/sign-in/recovery request mutation triggers revocation. A provider hash rehash conservatively requires reconnection.';
CREATE OR REPLACE FUNCTION public.saker_ai_connections(p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller(); c private.ai_connections%ROWTYPE; perms text[]; result jsonb;
BEGIN
  IF auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN RAISE EXCEPTION 'First party required.' USING ERRCODE='42501'; END IF;
  PERFORM private.saker_sync_lock_account(caller);
  IF p_action='create' THEN
    -- A credential update owns a NO KEY UPDATE lock on this Auth row. SHARE
    -- orders new grants before its revocation or waits for it and rechecks SID.
    PERFORM 1 FROM auth.users WHERE id=caller FOR SHARE;
    IF NOT FOUND OR NOT public.saker_account_access_allowed() THEN
      RAISE EXCEPTION 'The authenticated session is unavailable.' USING ERRCODE='42501'; END IF;
    IF NOT private.saker_ai_primary_assurance(caller) THEN
      RAISE EXCEPTION 'Sign in again before reconnecting AI.' USING ERRCODE='42501'; END IF;
    IF NOT public.saker_email_ownership_check(caller) THEN RAISE EXCEPTION 'Email ownership verification required.' USING ERRCODE='42501'; END IF;
    PERFORM private.saker_nutrition_fields(p_body,'{"issuer":"string","audience":"string","permissions":"array"}',ARRAY['issuer','audience','permissions']);
    IF jsonb_array_length(p_body->'permissions') NOT BETWEEN 1 AND 7 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_body->'permissions') x WHERE jsonb_typeof(x)<>'string') THEN
      RAISE EXCEPTION 'Invalid permissions.' USING ERRCODE='22023'; END IF;
    SELECT array_agg(value ORDER BY value) INTO perms FROM jsonb_array_elements_text(p_body->'permissions');
    IF cardinality(perms)<>(SELECT count(DISTINCT v) FROM unnest(perms) v)
      OR NOT perms <@ ARRAY['profile:read','weight:read','nutrition:read','workouts:read','planner:read','recovery:read','planner:write']
      OR p_body->>'issuer' !~ '^https://' OR p_body->>'audience' !~ '^https://' THEN
      RAISE EXCEPTION 'Invalid connection.' USING ERRCODE='22023'; END IF;
    INSERT INTO private.ai_connections(user_id,issuer,audience,permissions)
      VALUES(caller,p_body->>'issuer',p_body->>'audience',perms) RETURNING * INTO c;
    RETURN jsonb_build_object('id',c.id,'permissions',c.permissions,'created_at',c.created_at);
  ELSIF p_action='revoke' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"id":"uuid"}',ARRAY['id']);
    UPDATE private.ai_connections SET revoked_at=coalesce(revoked_at,clock_timestamp()) WHERE user_id=caller AND id=(p_body->>'id')::uuid;
    RETURN '{"revoked":true}'::jsonb;
  ELSIF p_action='list' AND p_body='{}'::jsonb THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'permissions',permissions,'created_at',created_at,'revoked_at',revoked_at) ORDER BY created_at DESC),'[]') INTO result
      FROM (SELECT * FROM private.ai_connections WHERE user_id=caller ORDER BY created_at DESC LIMIT 100) c;
    RETURN jsonb_build_object('items',result);
  END IF;
  RAISE EXCEPTION 'Invalid connection request.' USING ERRCODE='22023';
END; $function$;

NOTIFY pgrst,'reload schema';
COMMIT;
