-- Forward only: the approval-gated AI changeset framework. Previews run the
-- real per-domain executor in a rolled-back block; apply re-runs the stored
-- operations under fresh locks and refuses anything the athlete did not see.
-- Domain packages add private.saker_change_<domain>(uuid,jsonb) adapters.
BEGIN;

-- Planner Builder reviews and changesets share retention, quota and deletion,
-- but neither lookup may resolve the other's rows.
ALTER TABLE private.ai_plan_previews
  ADD COLUMN kind text NOT NULL DEFAULT 'planner_builder' CHECK (kind IN ('planner_builder','changeset')),
  ADD COLUMN required_scopes text[] NOT NULL DEFAULT '{planner:write}',
  ADD COLUMN after_digest bytea;
DO $request_key$ DECLARE constraint_name text; BEGIN
  SELECT conname INTO constraint_name FROM pg_constraint
    WHERE conrelid='private.ai_plan_previews'::regclass AND contype='u'
      AND pg_get_constraintdef(oid) LIKE '%(user_id, connection_id, request_id)%';
  IF constraint_name IS NULL THEN RAISE EXCEPTION 'Preview request key not found.'; END IF;
  EXECUTE format('ALTER TABLE private.ai_plan_previews DROP CONSTRAINT %I',constraint_name);
END; $request_key$;
ALTER TABLE private.ai_plan_previews ADD CONSTRAINT ai_plan_previews_request_key
  UNIQUE NULLS NOT DISTINCT (user_id,connection_id,kind,request_id);
ALTER TABLE private.ai_plan_previews ADD CONSTRAINT ai_plan_previews_changeset_digest
  CHECK (kind<>'changeset' OR applied_result IS NOT NULL OR after_digest IS NOT NULL);
COMMENT ON COLUMN private.ai_plan_previews.required_scopes IS
  'Every scope the reviewed preview needed; a delegated apply or status read must still hold all of them.';
COMMENT ON COLUMN private.ai_plan_previews.after_digest IS
  'SHA-256 over the normalized per-change after states shown at preview; apply refuses any difference.';

CREATE OR REPLACE FUNCTION private.saker_builder_plan(p_user uuid,p_connection uuid,p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE a jsonb; effects jsonb:='[]'; op jsonb; result jsonb; before_items jsonb:='[]'; after_items jsonb:='[]';
  preview_row private.ai_plan_previews%ROWTYPE; digest bytea; guards jsonb:='[]'; g jsonb; program uuid; version bigint;
BEGIN
  IF p_action='exercises' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"query":"string"}',ARRAY['query']);
    IF length(btrim(p_body->>'query')) NOT BETWEEN 2 AND 100 THEN RAISE EXCEPTION 'Invalid exercise query.' USING ERRCODE='22023'; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('catalog_exercise_id',catalog_id,'custom_exercise_id',custom_id,'name',name,'equipment',equipment) ORDER BY name,coalesce(catalog_id,custom_id)),'[]') INTO result
      FROM (SELECT * FROM (
        SELECT id catalog_id,NULL::uuid custom_id,canonical_name name,equipment FROM public.exercises WHERE archived_at IS NULL
        UNION ALL
        SELECT NULL::uuid,id,canonical_name,equipment FROM public.user_exercises WHERE user_id=p_user AND archived_at IS NULL
      ) sources WHERE strpos(lower(name),lower(btrim(p_body->>'query')))>0 ORDER BY name,coalesce(catalog_id,custom_id) LIMIT 21) matches;
    RETURN jsonb_build_object('items',CASE WHEN jsonb_array_length(result)>20 THEN result-20 ELSE result END,'has_more',jsonb_array_length(result)>20);
  END IF;
  IF p_action='detail' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"id":"uuid"}',ARRAY['id']);
    RETURN jsonb_build_object('item',private.saker_builder_detail(p_user,(p_body->>'id')::uuid));
  END IF;
  PERFORM private.saker_sync_lock_account(p_user);
  -- Preserve P9B order: account, public table barriers, then planner/workout streams.
  PERFORM private.saker_planner_lock_tables();
  INSERT INTO private.sync_streams(user_id,domain) VALUES(p_user,'planner'),(p_user,'workout') ON CONFLICT DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id=p_user AND domain IN ('planner','workout') ORDER BY domain FOR UPDATE;
  IF p_action='preview' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"request_id":"uuid","actions":"array"}',ARRAY['request_id','actions']);
    digest:=private.saker_sync_token_digest(p_body::text);
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE user_id=p_user AND connection_id IS NOT DISTINCT FROM p_connection
      AND kind='planner_builder' AND request_id=(p_body->>'request_id')::uuid;
    IF FOUND THEN
      IF preview_row.request_digest<>digest THEN RAISE EXCEPTION 'Request ID reused.' USING ERRCODE='PA409'; END IF;
      RETURN CASE WHEN preview_row.applied_result IS NOT NULL THEN preview_row.applied_result||'{"duplicate":true}'::jsonb ELSE preview_row.preview END;
    END IF;
    -- The account lock serializes this quota across connections and direct RPCs.
    -- Applied rows keep compact durable receipts; unused expired reviews can go.
    DELETE FROM private.ai_plan_previews WHERE user_id=p_user AND applied_result IS NULL AND expires_at<=clock_timestamp();
    IF (SELECT count(*) FROM private.ai_plan_previews WHERE user_id=p_user AND applied_result IS NULL)>=16 THEN
      RAISE EXCEPTION 'Too many pending previews.' USING ERRCODE='PA429'; END IF;
    FOR a IN SELECT value FROM jsonb_array_elements(p_body->'actions') LOOP
      effects:=effects||jsonb_build_array(jsonb_build_object('entity_type','planned_workout','entity_id',a->'id',
        'base_version',a->'expected_version','change_type',CASE WHEN a->>'action'='remove' THEN 'delete' ELSE 'upsert' END));
    END LOOP;
    op:=jsonb_build_object('operation_id',p_body->'request_id','entity_type','planned_workout','entity_id',p_body#>'{actions,0,id}',
      'command','edit_builder_plan','base_version',p_body#>'{actions,0,expected_version}','payload_version',1,
      'payload',jsonb_build_object('actions',p_body->'actions','expected_effects',effects));
    PERFORM private.saker_builder_validate(op);
    FOR a IN SELECT value FROM jsonb_array_elements(p_body->'actions') LOOP
      before_items:=before_items||jsonb_build_array(private.saker_builder_detail(p_user,(a->>'id')::uuid));
      program:=coalesce((a#>>'{workout,program_id}')::uuid,(private.saker_builder_detail(p_user,(a->>'id')::uuid)->>'program_id')::uuid);
      IF program IS NOT NULL THEN
        SELECT server_version INTO version FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_type='training_program' AND entity_id=program AND change_type='upsert';
        IF NOT FOUND THEN RAISE EXCEPTION 'Program unavailable.' USING ERRCODE='42501'; END IF;
        guards:=guards||jsonb_build_array(jsonb_build_object('id',program,'version',version));
      END IF;
    END LOOP;
    -- Run the actual shared domain executor, then rollback ALL domain/stream
    -- effects. The saved preview is the only durable output of validation.
    BEGIN
      result:=private.saker_planner_execute(p_user,op);
      IF result->>'operation_status'='applied' THEN
        FOR a IN SELECT value FROM jsonb_array_elements(p_body->'actions') LOOP
          after_items:=after_items||jsonb_build_array(private.saker_builder_detail(p_user,(a->>'id')::uuid));
        END LOOP;
      END IF;
      RAISE EXCEPTION 'Rollback preview.' USING ERRCODE='PA001';
    EXCEPTION WHEN SQLSTATE 'PA001' THEN NULL;
    END;
    IF result->>'operation_status'<>'applied' THEN
      RETURN jsonb_build_object('status',CASE WHEN result->>'operation_status'='conflict' THEN 'conflict' ELSE 'rejected' END,
        'code',coalesce(result->>'error_code','plan_changed'));
    END IF;
    INSERT INTO private.ai_plan_previews(user_id,connection_id,request_id,request_digest,operation,preview,guards)
      VALUES(p_user,p_connection,(p_body->>'request_id')::uuid,digest,op,'{}',guards) RETURNING * INTO preview_row;
    result:=jsonb_build_object('status','preview','preview_id',preview_row.id,'expires_at',preview_row.expires_at,
      'actions',p_body->'actions','before',before_items,'after',after_items);
    IF octet_length(result::text)>524288 THEN RAISE EXCEPTION 'Reduce the preview batch.' USING ERRCODE='22023'; END IF;
    UPDATE private.ai_plan_previews SET preview=result WHERE id=preview_row.id;
    RETURN result;
  ELSIF p_action='apply' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"preview_id":"uuid"}',ARRAY['preview_id']);
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE id=(p_body->>'preview_id')::uuid AND user_id=p_user
      AND connection_id IS NOT DISTINCT FROM p_connection AND kind='planner_builder' FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Preview unavailable.' USING ERRCODE='PA404'; END IF;
    -- Retained forever with the owning account: even an expired approved request
    -- can recover its committed result, but can never execute again.
    IF preview_row.applied_result IS NOT NULL THEN RETURN preview_row.applied_result||'{"duplicate":true}'::jsonb; END IF;
    IF preview_row.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Preview expired.' USING ERRCODE='PA410'; END IF;
    FOR g IN SELECT value FROM jsonb_array_elements(preview_row.guards) LOOP
      IF NOT EXISTS(SELECT 1 FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_type='training_program'
        AND entity_id=(g->>'id')::uuid AND server_version=(g->>'version')::bigint AND change_type='upsert') THEN
        RAISE EXCEPTION 'Plan changed.' USING ERRCODE='PA409'; END IF;
    END LOOP;
    result:=private.saker_planner_execute(p_user,preview_row.operation);
    IF result->>'operation_status'<>'applied' THEN RAISE EXCEPTION 'Plan changed.' USING ERRCODE='PA409'; END IF;
    SELECT jsonb_agg(jsonb_build_object('id',e->'entity_id','version',e->'version','deleted',e->>'change_type'='delete')) INTO effects
      FROM jsonb_array_elements(result->'effects') e;
    result:=jsonb_build_object('status','applied','preview_id',preview_row.id,'duplicate',false,'effects',effects);
    UPDATE private.ai_plan_previews SET applied_result=result,preview=result,operation='{}',guards='[]' WHERE id=preview_row.id;
    RETURN result;
  END IF;
  RAISE EXCEPTION 'Invalid plan request.' USING ERRCODE='22023';
END; $function$;

-- RFC 9562 UUIDv7: 48-bit Unix milliseconds, version 7, RFC variant, random rest.
CREATE FUNCTION private.saker_uuid_v7()
RETURNS uuid LANGUAGE plpgsql VOLATILE SET search_path='' AS $function$
DECLARE b bytea:=uuid_send(gen_random_uuid());
BEGIN
  b:=overlay(b PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp())*1000)::bigint) FROM 3) FROM 1 FOR 6);
  b:=set_byte(b,6,(get_byte(b,6)&15)|112);
  b:=set_byte(b,8,(get_byte(b,8)&63)|128);
  RETURN encode(b,'hex')::uuid;
END; $function$;

-- One row exists only while a changeset runs its domain executors. Deferred
-- closure makes a forgotten row abort the whole transaction.
CREATE TABLE private.ai_change_context (
  transaction_id xid8 PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  connection_id uuid REFERENCES private.ai_connections(id)
);
ALTER TABLE private.ai_change_context ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.ai_change_context FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
COMMENT ON TABLE private.ai_change_context IS
  'Internal transaction-scoped AI changeset authorization; must be empty at commit.';
CREATE FUNCTION private.saker_change_context_must_close()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  IF EXISTS(SELECT 1 FROM private.ai_change_context WHERE transaction_id=NEW.transaction_id) THEN
    RAISE EXCEPTION 'AI changeset did not close its write context.' USING ERRCODE='55000';
  END IF;
  RETURN NULL;
END; $function$;
CREATE CONSTRAINT TRIGGER ai_change_context_must_close AFTER INSERT ON private.ai_change_context
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.saker_change_context_must_close();

-- Owner-scoped writers that previously required auth.uid()=owner also accept
-- the owner's reviewed changeset, whose delegated session carries no auth.uid().
CREATE FUNCTION private.saker_write_authorized(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $function$
  SELECT p_user IS NOT NULL AND (auth.uid() IS NOT DISTINCT FROM p_user OR EXISTS(
    SELECT 1 FROM private.ai_change_context WHERE transaction_id=pg_current_xact_id_if_assigned() AND user_id=p_user));
$function$;

-- Same account -> public table barriers -> ordered stream rows as
-- saker_sync_push_impl, so a changeset and a device push never invert locks.
CREATE FUNCTION private.saker_change_lock(p_user uuid,p_domains text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE stream text; training boolean:=p_domains&&ARRAY['workouts','planner','programs','recovery'];
BEGIN
  IF p_domains IS NULL OR cardinality(p_domains)=0 OR EXISTS(SELECT 1 FROM unnest(p_domains) d WHERE private.saker_ai_change_scopes(d) IS NULL) THEN
    RAISE EXCEPTION 'Invalid change domains.' USING ERRCODE='22023'; END IF;
  PERFORM private.saker_sync_lock_account(p_user);
  IF 'nutrition'=ANY(p_domains) THEN
    LOCK TABLE public.food_logs,public.fasting_sessions,public.recipes,public.custom_foods,public.library_favorites,public.nutrition_goal_plans,
      public.nutrition_checkins,public.nutrition_goal_preferences,public.tdee_excluded_days,public.recipe_ingredients,public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  IF 'weight'=ANY(p_domains) THEN LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF 'water'=ANY(p_domains) THEN LOCK TABLE public.water_logs IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF training THEN LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF 'workouts'=ANY(p_domains) THEN LOCK TABLE public.routines,public.routine_exercises,public.routine_sets IN SHARE ROW EXCLUSIVE MODE; END IF;
  IF training THEN
    LOCK TABLE public.training_programs,public.planned_workouts,public.planned_workout_exercises,public.planned_workout_sets,
      public.planned_workout_steps,public.planned_recovery_sessions,public.recovery_sessions,public.health_activities IN SHARE ROW EXCLUSIVE MODE;
    LOCK TABLE public.workouts,public.workout_exercises,public.exercise_sets IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  FOR stream IN SELECT DISTINCT s FROM unnest(p_domains) d CROSS JOIN LATERAL unnest(CASE d
      WHEN 'weight' THEN ARRAY['weight','weight_goals'] WHEN 'water' THEN ARRAY['water'] WHEN 'nutrition' THEN ARRAY['nutrition']
      WHEN 'workouts' THEN ARRAY['custom_exercises','routines','workout','workouts']
      ELSE ARRAY['planner','workout','workouts'] END) s ORDER BY 1 LOOP
    INSERT INTO private.sync_streams(user_id,domain) VALUES(p_user,stream) ON CONFLICT (user_id,domain) DO NOTHING;
    PERFORM 1 FROM private.sync_streams WHERE user_id=p_user AND domain=stream FOR UPDATE;
  END LOOP;
END; $function$;

-- A delegated changeset is usable only while its live grant holds every scope.
CREATE FUNCTION private.saker_change_require_grant(p_connection uuid,p_scopes text[])
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $function$
BEGIN
  IF p_connection IS NULL THEN RETURN; END IF;
  IF p_scopes IS NULL OR NOT EXISTS(SELECT 1 FROM private.ai_connections WHERE id=p_connection AND revoked_at IS NULL AND p_scopes<@permissions) THEN
    RAISE EXCEPTION 'Permission denied.' USING ERRCODE='42501'; END IF;
END; $function$;

-- Volatile server bookkeeping never counts as a reviewed difference.
CREATE FUNCTION private.saker_change_normalize(p_value jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path='' AS $function$
  SELECT CASE jsonb_typeof(p_value)
    WHEN 'object' THEN (SELECT coalesce(jsonb_object_agg(key,private.saker_change_normalize(value)),'{}') FROM jsonb_each(p_value)
      WHERE key NOT IN ('created_at','updated_at','changed_at','sync_updated_at','server_time'))
    WHEN 'array' THEN (SELECT coalesce(jsonb_agg(private.saker_change_normalize(value) ORDER BY ordinality),'[]') FROM jsonb_array_elements(p_value) WITH ORDINALITY)
    ELSE p_value END;
$function$;

-- Calls one domain adapter. Adapter contract (one function per domain):
--   private.saker_change_<domain>(p_user uuid, p_change jsonb) RETURNS jsonb
--   p_change: {index, domain, command, entity_id, expected_version, payload, operation_id, requested_at}
--     entity_id is minted (UUIDv7) for creates that omitted it; operation_id and
--     requested_at are fixed at preview so apply rebuilds the same operation.
--   applied: {status:'applied', entity_type, entity_id, operation, before, after?,
--             effects:[{stream, entity_type, id}]}
--     operation is the device-grammar operation the executor ran; effects name
--     every sync_entities head it published. after defaults to the first head.
--   refused: {status:'conflict'|'rejected', code}
-- Adapters run inside the change context, never SET CONSTRAINTS and never
-- commit; the run flushes deferred captures once, after every change.
CREATE FUNCTION private.saker_change_dispatch(p_user uuid,p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE adapter text:='saker_change_'||(p_change->>'domain'); r jsonb;
BEGIN
  IF private.saker_ai_change_scopes(p_change->>'domain') IS NULL THEN RAISE EXCEPTION 'Invalid change domain.' USING ERRCODE='22023'; END IF;
  IF to_regprocedure(format('private.%I(uuid,jsonb)',adapter)) IS NULL THEN
    RAISE EXCEPTION 'Changes to % are not available yet.',p_change->>'domain' USING ERRCODE='PA422'; END IF;
  EXECUTE format('SELECT private.%I($1,$2)',adapter) INTO r USING p_user,p_change;
  IF jsonb_typeof(r) IS DISTINCT FROM 'object' OR r->>'status' IS NULL OR r->>'status' NOT IN ('applied','conflict','rejected') THEN
    RAISE EXCEPTION 'Change adapter returned an invalid result.' USING ERRCODE='55000'; END IF;
  IF r->>'status'<>'applied' THEN
    RETURN jsonb_build_object('status',r->>'status','code',coalesce(r->>'code',CASE WHEN r->>'status'='conflict' THEN 'change_conflict' ELSE 'change_rejected' END));
  END IF;
  IF NOT r ?& ARRAY['entity_type','entity_id','operation','before','effects'] OR r->>'entity_id' IS DISTINCT FROM p_change->>'entity_id'
    OR jsonb_typeof(r->'operation')<>'object' OR jsonb_typeof(r->'effects')<>'array' OR jsonb_array_length(r->'effects') NOT BETWEEN 1 AND 64
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(r->'effects') e WHERE NOT e ?& ARRAY['stream','entity_type','id']) THEN
    RAISE EXCEPTION 'Change adapter returned an invalid result.' USING ERRCODE='55000'; END IF;
  RETURN r;
END; $function$;

-- Runs every change in order inside the owner's change context. A refused
-- change stops the run; callers roll back whatever earlier changes wrote.
CREATE FUNCTION private.saker_change_run(p_user uuid,p_connection uuid,p_changes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE change jsonb; r jsonb; items jsonb:='[]'; published jsonb:='[]'; e jsonb; effects jsonb; head private.sync_entities%ROWTYPE;
BEGIN
  -- Legacy row triggers re-own writes to auth.uid(); another signed-in
  -- identity must never carry this owner's changeset.
  IF auth.uid() IS DISTINCT FROM p_user AND (auth.uid() IS NOT NULL OR p_connection IS NULL) THEN
    RAISE EXCEPTION 'Changeset caller mismatch.' USING ERRCODE='42501'; END IF;
  INSERT INTO private.ai_change_context(transaction_id,user_id,connection_id) VALUES(pg_current_xact_id(),p_user,p_connection);
  FOR change IN SELECT value FROM jsonb_array_elements(p_changes) ORDER BY (value->>'index')::integer LOOP
    r:=private.saker_change_dispatch(p_user,change);
    IF r->>'status'<>'applied' THEN
      DELETE FROM private.ai_change_context WHERE transaction_id=pg_current_xact_id();
      RETURN r||jsonb_build_object('index',(change->>'index')::integer);
    END IF;
    items:=items||jsonb_build_array(r||jsonb_build_object('index',(change->>'index')::integer));
  END LOOP;
  DELETE FROM private.ai_change_context WHERE transaction_id=pg_current_xact_id();
  -- Deferred captures and closure checks fire here, inside the caller's block,
  -- not at a commit a preview never reaches. Every deferrable constraint in
  -- this schema is INITIALLY DEFERRED, so ALL DEFERRED restores the default.
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
  -- Every declared effect must now be a device-visible head with its change.
  FOR r IN SELECT value FROM jsonb_array_elements(items) LOOP
    effects:='[]';
    FOR e IN SELECT value FROM jsonb_array_elements(r->'effects') LOOP
      SELECT s.* INTO head FROM private.sync_entities s WHERE s.user_id=p_user AND s.domain=e->>'stream'
        AND s.entity_type=e->>'entity_type' AND s.entity_id=(e->>'id')::uuid;
      IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM private.sync_changes c WHERE c.user_id=p_user AND c.domain=head.domain
          AND c.entity_type=head.entity_type AND c.entity_id=head.entity_id AND c.server_version=head.server_version) THEN
        RAISE EXCEPTION 'Change did not publish its declared effects.' USING ERRCODE='55000'; END IF;
      effects:=effects||jsonb_build_array(jsonb_build_object('stream',head.domain,'entity_type',head.entity_type,'id',head.entity_id,
        'version',head.server_version,'deleted',head.change_type='delete','record',head.record));
    END LOOP;
    IF NOT r ? 'after' THEN r:=r||jsonb_build_object('after',effects#>'{0,record}'); END IF;
    published:=published||jsonb_build_array(r||jsonb_build_object('effects',
      (SELECT jsonb_agg(x-'record' ORDER BY o) FROM jsonb_array_elements(effects) WITH ORDINALITY t(x,o))));
  END LOOP;
  RETURN jsonb_build_object('status','applied','items',published);
END; $function$;

CREATE OR REPLACE FUNCTION private.saker_change_plan(p_user uuid,p_connection uuid,p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET timezone='UTC' AS $function$
DECLARE change jsonb; normalized jsonb:='[]'; result jsonb; failure jsonb; item jsonb; stored jsonb:='[]'; shown jsonb:='[]';
  effects jsonb:='[]'; preview_row private.ai_plan_previews%ROWTYPE; digest bytea; scopes text[]; domains text[];
  targets uuid[]:='{}'; target uuid; position integer:=0; requested timestamptz:=clock_timestamp(); digests text:='';
  item_digest text;
BEGIN
  IF p_action='change_status' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"preview_id":"uuid"}',ARRAY['preview_id']);
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE id=(p_body->>'preview_id')::uuid AND user_id=p_user
      AND connection_id IS NOT DISTINCT FROM p_connection AND kind='changeset';
    IF NOT FOUND THEN RAISE EXCEPTION 'Preview unavailable.' USING ERRCODE='PA404'; END IF;
    PERFORM private.saker_change_require_grant(p_connection,preview_row.required_scopes);
    IF preview_row.applied_result IS NOT NULL THEN RETURN preview_row.applied_result; END IF;
    IF preview_row.expires_at<=clock_timestamp() THEN
      RETURN jsonb_build_object('status','expired','preview_id',preview_row.id,'expires_at',preview_row.expires_at); END IF;
    RETURN preview_row.preview||'{"status":"pending"}'::jsonb;
  ELSIF p_action='change_preview' THEN
    IF octet_length(p_body::text)>524288 THEN RAISE EXCEPTION 'Reduce the changeset.' USING ERRCODE='22023'; END IF;
    PERFORM private.saker_nutrition_fields(p_body,'{"request_id":"uuid","summary":"string","changes":"array"}',ARRAY['request_id','changes']);
    scopes:=private.saker_ai_changeset_scopes(p_body);
    IF scopes IS NULL OR length(p_body->>'summary')>280 THEN RAISE EXCEPTION 'Invalid changes.' USING ERRCODE='22023'; END IF;
    PERFORM private.saker_change_require_grant(p_connection,scopes);
    FOR change IN SELECT value FROM jsonb_array_elements(p_body->'changes') LOOP
      PERFORM private.saker_nutrition_fields(change,'{"domain":"string","command":"string","entity_id":"uuid","expected_version":"base","payload":"object"}',
        ARRAY['domain','command','expected_version','payload']);
      -- Only a create (version 0) may leave its identity to the server.
      IF change->>'command' !~ '^[a-z_]{1,64}$' OR (NOT change ? 'entity_id' AND (change->>'expected_version')::bigint<>0) THEN
        RAISE EXCEPTION 'Invalid change.' USING ERRCODE='22023'; END IF;
    END LOOP;
    SELECT array_agg(DISTINCT value->>'domain' ORDER BY value->>'domain') INTO domains FROM jsonb_array_elements(p_body->'changes');
    PERFORM private.saker_change_lock(p_user,domains);
    digest:=private.saker_sync_token_digest(p_body::text);
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE user_id=p_user AND connection_id IS NOT DISTINCT FROM p_connection
      AND kind='changeset' AND request_id=(p_body->>'request_id')::uuid;
    IF FOUND THEN
      IF preview_row.request_digest<>digest THEN RAISE EXCEPTION 'Request ID reused.' USING ERRCODE='PA409'; END IF;
      RETURN CASE WHEN preview_row.applied_result IS NOT NULL THEN preview_row.applied_result||'{"duplicate":true}'::jsonb ELSE preview_row.preview END;
    END IF;
    -- Shared with Builder reviews: one pending quota per account.
    DELETE FROM private.ai_plan_previews WHERE user_id=p_user AND applied_result IS NULL AND expires_at<=clock_timestamp();
    IF (SELECT count(*) FROM private.ai_plan_previews WHERE user_id=p_user AND applied_result IS NULL)>=16 THEN
      RAISE EXCEPTION 'Too many pending previews.' USING ERRCODE='PA429'; END IF;
    FOR change IN SELECT value FROM jsonb_array_elements(p_body->'changes') WITH ORDINALITY ORDER BY ordinality LOOP
      target:=coalesce((change->>'entity_id')::uuid,private.saker_uuid_v7());
      IF target=ANY(targets) THEN RAISE EXCEPTION 'Each change needs its own record.' USING ERRCODE='22023'; END IF;
      targets:=targets||target;
      normalized:=normalized||jsonb_build_array(jsonb_build_object('index',position,'domain',change->'domain','command',change->'command',
        'entity_id',target,'expected_version',change->'expected_version','payload',change->'payload',
        'operation_id',private.saker_uuid_v7(),'requested_at',requested));
      position:=position+1;
    END LOOP;
    -- Run the real executors, then roll back every domain, stream and cursor
    -- effect. The saved preview is the only durable output.
    BEGIN
      result:=private.saker_change_run(p_user,p_connection,normalized);
      RAISE EXCEPTION 'Rollback preview.' USING ERRCODE='PA001';
    EXCEPTION
      WHEN SQLSTATE 'PA001' THEN NULL;
      WHEN integrity_constraint_violation THEN
        result:=jsonb_build_object('status','rejected','code','change_rejected','index',NULL);
    END;
    IF result->>'status'<>'applied' THEN RETURN result; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(result->'items') ORDER BY (value->>'index')::integer LOOP
      change:=normalized->((item->>'index')::integer);
      item_digest:=encode(sha256(convert_to(jsonb_build_object('entity_type',item->'entity_type','entity_id',item->'entity_id',
        'after',private.saker_change_normalize(item->'after'))::text,'UTF8')),'hex');
      digests:=digests||item_digest;
      stored:=stored||jsonb_build_array(jsonb_build_object('change',change,'operation',item->'operation','after_digest',item_digest));
      shown:=shown||jsonb_build_array(jsonb_build_object('index',change->'index','domain',change->'domain','command',change->'command',
        'entity_type',item->'entity_type','entity_id',item->'entity_id','expected_version',change->'expected_version',
        'before',item->'before','after',item->'after',
        'effects',(SELECT jsonb_agg(jsonb_build_object('domain',change->'domain','entity_type',e->'entity_type','id',e->'id','version',e->'version','deleted',e->'deleted'))
          FROM jsonb_array_elements(item->'effects') e)));
    END LOOP;
    INSERT INTO private.ai_plan_previews(user_id,connection_id,request_id,request_digest,operation,preview,guards,kind,required_scopes,after_digest)
      VALUES(p_user,p_connection,(p_body->>'request_id')::uuid,digest,jsonb_build_object('domains',to_jsonb(domains),'changes',stored),'{}','[]',
        'changeset',scopes,sha256(convert_to(digests,'UTF8'))) RETURNING * INTO preview_row;
    result:=jsonb_build_object('status','preview','preview_id',preview_row.id,'expires_at',preview_row.expires_at,
      'summary',p_body->'summary','changes',shown);
    IF octet_length(result::text)>524288 THEN RAISE EXCEPTION 'Reduce the changeset.' USING ERRCODE='22023'; END IF;
    UPDATE private.ai_plan_previews SET preview=result WHERE id=preview_row.id;
    RETURN result;
  ELSIF p_action='change_apply' THEN
    PERFORM private.saker_nutrition_fields(p_body,'{"preview_id":"uuid"}',ARRAY['preview_id']);
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE id=(p_body->>'preview_id')::uuid AND user_id=p_user
      AND connection_id IS NOT DISTINCT FROM p_connection AND kind='changeset';
    IF NOT FOUND THEN RAISE EXCEPTION 'Preview unavailable.' USING ERRCODE='PA404'; END IF;
    PERFORM private.saker_change_require_grant(p_connection,preview_row.required_scopes);
    IF preview_row.applied_result IS NULL THEN
      IF preview_row.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Preview expired.' USING ERRCODE='PA410'; END IF;
      -- Fresh locks in push order first, then the review row itself.
      PERFORM private.saker_change_lock(p_user,ARRAY(SELECT jsonb_array_elements_text(preview_row.operation->'domains')));
      SELECT * INTO preview_row FROM private.ai_plan_previews WHERE id=preview_row.id FOR UPDATE;
    END IF;
    -- Retained with the account: a repeated approval recovers the receipt but
    -- can never execute again, even after the review expired.
    IF preview_row.applied_result IS NOT NULL THEN RETURN preview_row.applied_result||'{"duplicate":true}'::jsonb; END IF;
    IF preview_row.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Preview expired.' USING ERRCODE='PA410'; END IF;
    SELECT jsonb_agg(value->'change' ORDER BY (value#>>'{change,index}')::integer) INTO normalized FROM jsonb_array_elements(preview_row.operation->'changes');
    BEGIN
      result:=private.saker_change_run(p_user,p_connection,normalized);
      IF result->>'status'<>'applied' THEN failure:=result; RAISE EXCEPTION 'Changeset refused.' USING ERRCODE='PA002'; END IF;
      FOR item IN SELECT value FROM jsonb_array_elements(result->'items') LOOP
        stored:=preview_row.operation->'changes'->((item->>'index')::integer);
        item_digest:=encode(sha256(convert_to(jsonb_build_object('entity_type',item->'entity_type','entity_id',item->'entity_id',
          'after',private.saker_change_normalize(item->'after'))::text,'UTF8')),'hex');
        -- The athlete approved this exact operation and this exact outcome.
        IF item->'operation' IS DISTINCT FROM stored->'operation' OR item_digest IS DISTINCT FROM stored->>'after_digest' THEN
          failure:=jsonb_build_object('status','conflict','code','change_conflict','index',(item->>'index')::integer);
          RAISE EXCEPTION 'Changeset changed.' USING ERRCODE='PA002';
        END IF;
        digests:=digests||item_digest;
        effects:=effects||(SELECT jsonb_agg(jsonb_build_object('domain',stored#>'{change,domain}','entity_type',e->'entity_type','id',e->'id','version',e->'version','deleted',e->'deleted'))
          FROM jsonb_array_elements(item->'effects') e);
      END LOOP;
      IF sha256(convert_to(digests,'UTF8')) IS DISTINCT FROM preview_row.after_digest THEN
        failure:=jsonb_build_object('status','conflict','code','change_conflict','index',NULL);
        RAISE EXCEPTION 'Changeset changed.' USING ERRCODE='PA002';
      END IF;
    EXCEPTION
      WHEN SQLSTATE 'PA002' THEN RETURN failure;
      WHEN integrity_constraint_violation THEN RETURN jsonb_build_object('status','rejected','code','change_rejected','index',NULL);
    END;
    result:=jsonb_build_object('status','applied','preview_id',preview_row.id,'duplicate',false,'effects',effects);
    UPDATE private.ai_plan_previews SET applied_result=result,preview=result,operation='{}',guards='[]' WHERE id=preview_row.id;
    RETURN result;
  END IF;
  RAISE EXCEPTION 'Invalid change request.' USING ERRCODE='22023';
END; $function$;

-- The athlete's own session (app and website chat). No signed approval exists
-- on this path, so clients call apply only from an explicit athlete tap.
CREATE FUNCTION public.saker_api_change(p_action text,p_body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE caller uuid:=private.saker_sync_require_caller();
BEGIN
  IF auth.jwt() ? 'client_id' OR auth.jwt() ? 'saker_scopes' THEN RAISE EXCEPTION 'First party required.' USING ERRCODE='42501'; END IF;
  IF p_action IS NULL OR p_action NOT IN ('preview','apply','status') THEN RAISE EXCEPTION 'Invalid change request.' USING ERRCODE='22023'; END IF;
  RETURN private.saker_change_plan(caller,NULL,'change_'||p_action,p_body);
END; $function$;

REVOKE ALL ON FUNCTION private.saker_uuid_v7(),private.saker_change_context_must_close(),private.saker_write_authorized(uuid),
  private.saker_change_lock(uuid,text[]),private.saker_change_require_grant(uuid,text[]),private.saker_change_normalize(jsonb),
  private.saker_change_dispatch(uuid,jsonb),private.saker_change_run(uuid,uuid,jsonb),private.saker_change_plan(uuid,uuid,text,jsonb),
  private.saker_builder_plan(uuid,uuid,text,jsonb)
  FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
REVOKE ALL ON FUNCTION public.saker_api_change(text,jsonb) FROM PUBLIC,anon,authenticated,service_role,saker_semantic;
GRANT EXECUTE ON FUNCTION public.saker_api_change(text,jsonb) TO authenticated;
COMMENT ON TABLE private.ai_plan_previews IS 'At most 16 unused reviews (Builder and changeset) per account; expired reviews cleaned on new preview and by cron. Applied rows retain compact account-lifetime idempotency receipts.';
NOTIFY pgrst,'reload schema';
COMMIT;
