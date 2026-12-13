BEGIN;

-- Proof is issued only by trusted servers after redeeming a provider email token.
-- Old auto-confirm timestamps and editable Auth metadata are never backfilled.
CREATE TABLE private.saker_email_ownership_proofs (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email_sha256 text NOT NULL CHECK (email_sha256 ~ '^[0-9a-f]{64}$'),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE private.saker_email_ownership_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enforcement_required boolean NOT NULL DEFAULT false
);
INSERT INTO private.saker_email_ownership_policy(singleton,enforcement_required) VALUES(true,false);
ALTER TABLE private.saker_email_ownership_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.saker_email_ownership_policy ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_email_ownership_proofs,private.saker_email_ownership_policy FROM PUBLIC,anon,authenticated,service_role,saker_semantic;

CREATE FUNCTION private.saker_current_email_proven(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM auth.users u JOIN private.saker_email_ownership_proofs p ON p.user_id=u.id
    WHERE u.id=p_user AND NOT coalesce(u.is_anonymous,false) AND nullif(u.email,'') IS NOT NULL
    AND p.email_sha256=encode(sha256(convert_to(u.email,'UTF8')),'hex'));
$$;
REVOKE ALL ON FUNCTION private.saker_current_email_proven(uuid) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;

CREATE FUNCTION public.saker_record_email_ownership(p_user uuid,p_email text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_user IS NULL OR nullif(p_email,'') IS NULL OR length(p_email)>254 THEN
    RAISE EXCEPTION 'Invalid provider verification.' USING ERRCODE='22023'; END IF;
  PERFORM 1 FROM auth.users WHERE id=p_user AND email=p_email AND NOT coalesce(is_anonymous,false) FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.account_deletion_requests WHERE user_id=p_user
      AND status IN ('in_progress','failed','completed')) THEN
    RAISE EXCEPTION 'The verified account is unavailable or its email changed.' USING ERRCODE='42501'; END IF;
  INSERT INTO private.saker_email_ownership_proofs(user_id,email_sha256)
    VALUES(p_user,encode(sha256(convert_to(p_email,'UTF8')),'hex'))
    ON CONFLICT(user_id) DO UPDATE SET email_sha256=excluded.email_sha256,verified_at=clock_timestamp();
  RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.saker_record_email_ownership(uuid,text) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
GRANT EXECUTE ON FUNCTION public.saker_record_email_ownership(uuid,text) TO service_role;

CREATE FUNCTION public.saker_email_ownership_status()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE owner uuid:=auth.uid();
BEGIN
  IF owner IS NULL OR NOT public.saker_account_access_allowed()
    OR coalesce((auth.jwt()->>'is_anonymous')::boolean,false)
    OR NOT EXISTS(SELECT 1 FROM auth.users WHERE id=owner AND NOT coalesce(is_anonymous,false)) THEN
    RAISE EXCEPTION 'A live Saker account is required.' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('verified',private.saker_current_email_proven(owner),
    'enforcement_required',(SELECT enforcement_required FROM private.saker_email_ownership_policy WHERE singleton));
END; $$;
REVOKE ALL ON FUNCTION public.saker_email_ownership_status() FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
GRANT EXECUTE ON FUNCTION public.saker_email_ownership_status() TO authenticated;

-- The backend already verifies first-party SIDs/delegated grants independently.
-- This scoped lookup adds current-email proof without changing native Data API access.
CREATE FUNCTION public.saker_email_ownership_check(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM auth.users u WHERE u.id=p_user AND NOT coalesce(u.is_anonymous,false)
    AND nullif(u.email,'') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.account_deletion_requests d
      WHERE d.user_id=u.id AND d.status IN ('in_progress','failed','completed'))
    AND ((SELECT NOT enforcement_required FROM private.saker_email_ownership_policy WHERE singleton)
      OR private.saker_current_email_proven(u.id)));
$$;
REVOKE ALL ON FUNCTION public.saker_email_ownership_check(uuid) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
GRANT EXECUTE ON FUNCTION public.saker_email_ownership_check(uuid) TO service_role,saker_semantic;

CREATE FUNCTION public.saker_set_email_ownership_enforcement(p_enabled boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'An explicit policy value is required.' USING ERRCODE='22023'; END IF;
  UPDATE private.saker_email_ownership_policy SET enforcement_required=p_enabled WHERE singleton;
END; $$;
REVOKE ALL ON FUNCTION public.saker_set_email_ownership_enforcement(boolean) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
GRANT EXECUTE ON FUNCTION public.saker_set_email_ownership_enforcement(boolean) TO service_role;

CREATE FUNCTION private.saker_invalidate_email_ownership()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NEW.email IS DISTINCT FROM OLD.email THEN DELETE FROM private.saker_email_ownership_proofs WHERE user_id=NEW.id; END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION private.saker_invalidate_email_ownership() FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
CREATE TRIGGER saker_invalidate_email_ownership AFTER UPDATE OF email ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.saker_invalidate_email_ownership();

COMMENT ON TABLE private.saker_email_ownership_policy IS 'Staged Connect/API email proof gate. Defaults OFF; strict release requires explicit trusted enablement after the verification UI, mail template, callback and old-account acceptance checks pass.';
-- Keep list/revocation available while enforcing all existing delegated grants.
CREATE OR REPLACE FUNCTION public.saker_ai_connections(p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller(); c private.ai_connections%ROWTYPE; perms text[]; result jsonb;
BEGIN
  IF auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN RAISE EXCEPTION 'First party required.' USING ERRCODE='42501'; END IF;
  PERFORM private.saker_sync_lock_account(caller);
  IF p_action='create' THEN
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

CREATE OR REPLACE FUNCTION saker_semantic.execute(p_issuer text,p_subject uuid,p_client text,p_audience text,p_action text,p_body jsonb,p_approved_preview uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE c private.ai_connections%ROWTYPE; required text; owner_id uuid;
BEGIN
  -- Resolve once, then take the account lock before connection lock (deletion
  -- uses account -> FK/connection). Recheck live mapping after acquiring both.
  SELECT user_id INTO owner_id FROM private.ai_connections WHERE id=p_subject;
  IF owner_id IS NULL THEN RAISE EXCEPTION 'Connection unavailable.' USING ERRCODE='42501'; END IF;
  PERFORM private.saker_sync_lock_account(owner_id);
  SELECT * INTO c FROM private.ai_connections WHERE id=p_subject AND user_id=owner_id AND issuer=p_issuer
    AND client_id=p_client AND audience=p_audience AND revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Connection unavailable.' USING ERRCODE='42501'; END IF;
  IF NOT public.saker_email_ownership_check(owner_id) THEN RAISE EXCEPTION 'Email ownership verification required.' USING ERRCODE='42501'; END IF;
  required:=CASE p_action WHEN 'me' THEN 'profile:read' WHEN 'detail' THEN 'planner:read' WHEN 'exercises' THEN 'planner:read'
    WHEN 'preview' THEN 'planner:write' WHEN 'apply' THEN 'planner:write'
    WHEN 'read' THEN (p_body->>'resource')||':read' END;
  IF required IS NULL OR NOT required=ANY(c.permissions) THEN RAISE EXCEPTION 'Permission denied.' USING ERRCODE='42501'; END IF;
  IF p_action='preview' AND NOT 'planner:read'=ANY(c.permissions) THEN RAISE EXCEPTION 'Read permission required for preview.' USING ERRCODE='42501'; END IF;
  IF p_action='me' THEN RETURN jsonb_build_object('id',c.user_id,'permissions',c.permissions); END IF;
  IF p_action='read' THEN
    RETURN private.saker_api_read_for_user(c.user_id,p_body->>'resource',p_body->>'from',p_body->>'to',
      (p_body->>'after')::uuid,(p_body->>'limit')::integer,(p_body->>'id')::uuid);
  END IF;
  IF p_action='apply' AND (p_approved_preview IS NULL OR p_approved_preview IS DISTINCT FROM (p_body->>'preview_id')::uuid) THEN
    RAISE EXCEPTION 'Reviewed approval required.' USING ERRCODE='42501'; END IF;
  RETURN private.saker_builder_plan(c.user_id,c.id,p_action,p_body);
END; $function$;

NOTIFY pgrst,'reload schema';
COMMIT;
