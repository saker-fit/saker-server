-- Forward only: widen AI connection scopes and route semantic authorization
-- through resource/change scope helpers. Changeset actions are reserved here
-- and implemented by the changeset framework migration; until then they refuse.
BEGIN;

-- Existing grants are immutable and stay valid: the new list is a superset.
DO $scope_check$ DECLARE constraint_name text; BEGIN
  SELECT conname INTO constraint_name FROM pg_constraint
    WHERE conrelid='private.ai_connections'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%permissions%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE private.ai_connections DROP CONSTRAINT %I',constraint_name);
  END IF;
END; $scope_check$;
ALTER TABLE private.ai_connections ADD CONSTRAINT ai_connections_permissions_check
  CHECK (cardinality(permissions) BETWEEN 1 AND 12 AND permissions <@ ARRAY[
    'profile:read','weight:read','nutrition:read','workouts:read','planner:read','recovery:read','health:read',
    'weight:write','nutrition:write','workouts:write','planner:write','recovery:write']) NOT VALID;
ALTER TABLE private.ai_connections VALIDATE CONSTRAINT ai_connections_permissions_check;

-- Read resource -> required scope. NULL means the resource is not exposed.
CREATE FUNCTION private.saker_ai_resource_scope(p_resource text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
  SELECT CASE p_resource
    WHEN 'weight' THEN 'weight:read' WHEN 'weight_goal' THEN 'weight:read'
    WHEN 'nutrition' THEN 'nutrition:read' WHEN 'food_logs' THEN 'nutrition:read'
    WHEN 'water' THEN 'nutrition:read' WHEN 'fasting' THEN 'nutrition:read' WHEN 'nutrition_goals' THEN 'nutrition:read'
    WHEN 'workouts' THEN 'workouts:read' WHEN 'routines' THEN 'workouts:read' WHEN 'custom_exercises' THEN 'workouts:read'
    WHEN 'planner' THEN 'planner:read' WHEN 'programs' THEN 'planner:read'
    WHEN 'recovery' THEN 'recovery:read'
    WHEN 'health' THEN 'health:read' WHEN 'health_activities' THEN 'health:read'
    WHEN 'context' THEN 'profile:read'
  END;
$function$;

-- Change domain -> {write scope, read scope}. A write always needs the matching
-- read so the reviewed before/after data is visible to the same grant.
CREATE FUNCTION private.saker_ai_change_scopes(p_domain text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
  SELECT CASE p_domain
    WHEN 'weight' THEN ARRAY['weight:write','weight:read']
    WHEN 'water' THEN ARRAY['nutrition:write','nutrition:read']
    WHEN 'nutrition' THEN ARRAY['nutrition:write','nutrition:read']
    WHEN 'workouts' THEN ARRAY['workouts:write','workouts:read']
    WHEN 'recovery' THEN ARRAY['recovery:write','recovery:read']
    WHEN 'planner' THEN ARRAY['planner:write','planner:read']
    WHEN 'programs' THEN ARRAY['planner:write','planner:read']
  END;
$function$;
REVOKE ALL ON FUNCTION private.saker_ai_resource_scope(text) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
REVOKE ALL ON FUNCTION private.saker_ai_change_scopes(text) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;

-- Every scope a changeset body needs, or NULL when any domain is unknown.
CREATE FUNCTION private.saker_ai_changeset_scopes(p_body jsonb)
RETURNS text[] LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $function$
DECLARE change jsonb; scopes text[]:='{}'; domain_scopes text[];
BEGIN
  IF jsonb_typeof(p_body->'changes')<>'array' OR jsonb_array_length(p_body->'changes') NOT BETWEEN 1 AND 8 THEN RETURN NULL; END IF;
  FOR change IN SELECT value FROM jsonb_array_elements(p_body->'changes') LOOP
    domain_scopes:=private.saker_ai_change_scopes(change->>'domain');
    IF domain_scopes IS NULL THEN RETURN NULL; END IF;
    scopes:=scopes||domain_scopes;
  END LOOP;
  RETURN ARRAY(SELECT DISTINCT unnest(scopes) ORDER BY 1);
END; $function$;
REVOKE ALL ON FUNCTION private.saker_ai_changeset_scopes(jsonb) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;

-- Reserved changeset entry point. The framework migration replaces this body.
CREATE FUNCTION private.saker_change_plan(p_user uuid,p_connection uuid,p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  RAISE EXCEPTION 'AI changes are not available yet.' USING ERRCODE='0A000';
END; $function$;
REVOKE ALL ON FUNCTION private.saker_change_plan(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;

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
    IF jsonb_array_length(p_body->'permissions') NOT BETWEEN 1 AND 12 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_body->'permissions') x WHERE jsonb_typeof(x)<>'string') THEN
      RAISE EXCEPTION 'Invalid permissions.' USING ERRCODE='22023'; END IF;
    SELECT array_agg(value ORDER BY value) INTO perms FROM jsonb_array_elements_text(p_body->'permissions');
    IF cardinality(perms)<>(SELECT count(DISTINCT v) FROM unnest(perms) v)
      OR NOT perms <@ ARRAY['profile:read','weight:read','nutrition:read','workouts:read','planner:read','recovery:read','health:read',
        'weight:write','nutrition:write','workouts:write','planner:write','recovery:write']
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
DECLARE c private.ai_connections%ROWTYPE; required text[]; owner_id uuid;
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
  required:=CASE p_action
    WHEN 'me' THEN ARRAY['profile:read']
    WHEN 'detail' THEN ARRAY['planner:read'] WHEN 'exercises' THEN ARRAY['planner:read']
    WHEN 'preview' THEN ARRAY['planner:write','planner:read'] WHEN 'apply' THEN ARRAY['planner:write']
    WHEN 'read' THEN ARRAY[private.saker_ai_resource_scope(p_body->>'resource')]
    WHEN 'change_preview' THEN private.saker_ai_changeset_scopes(p_body)
    -- Apply and status are rechecked against the stored preview's scopes.
    WHEN 'change_apply' THEN ARRAY[]::text[] WHEN 'change_status' THEN ARRAY[]::text[]
  END;
  IF required IS NULL OR array_position(required,NULL) IS NOT NULL OR NOT required<@c.permissions THEN
    RAISE EXCEPTION 'Permission denied.' USING ERRCODE='42501'; END IF;
  IF p_action='me' THEN RETURN jsonb_build_object('id',c.user_id,'permissions',c.permissions); END IF;
  IF p_action='read' THEN
    RETURN private.saker_api_read_for_user(c.user_id,p_body->>'resource',p_body->>'from',p_body->>'to',
      (p_body->>'after')::uuid,(p_body->>'limit')::integer,(p_body->>'id')::uuid);
  END IF;
  IF p_action IN ('apply','change_apply') AND (p_approved_preview IS NULL OR p_approved_preview IS DISTINCT FROM (p_body->>'preview_id')::uuid) THEN
    RAISE EXCEPTION 'Reviewed approval required.' USING ERRCODE='42501'; END IF;
  IF p_action IN ('change_preview','change_apply','change_status') THEN
    RETURN private.saker_change_plan(c.user_id,c.id,p_action,p_body);
  END IF;
  RETURN private.saker_builder_plan(c.user_id,c.id,p_action,p_body);
END; $function$;

NOTIFY pgrst,'reload schema';
COMMIT;
