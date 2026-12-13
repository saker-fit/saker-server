-- Connect AI review storage is bounded across all clients and direct RPCs.
-- No deployment has occurred; this is a forward correction to the tested graph.
BEGIN;
CREATE INDEX ai_plan_previews_pending_owner ON private.ai_plan_previews(user_id,expires_at) WHERE applied_result IS NULL;
UPDATE private.ai_plan_previews SET preview=applied_result,operation='{}',guards='[]' WHERE applied_result IS NOT NULL;
DELETE FROM private.ai_plan_previews WHERE applied_result IS NULL AND expires_at<=clock_timestamp();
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
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE user_id=p_user AND connection_id IS NOT DISTINCT FROM p_connection AND request_id=(p_body->>'request_id')::uuid;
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
    SELECT * INTO preview_row FROM private.ai_plan_previews WHERE id=(p_body->>'preview_id')::uuid AND user_id=p_user AND connection_id IS NOT DISTINCT FROM p_connection FOR UPDATE;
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
COMMENT ON TABLE private.ai_plan_previews IS 'At most 16 unused reviews per account; expired reviews cleaned on new preview. Applied rows retain compact account-lifetime idempotency receipts.';
NOTIFY pgrst,'reload schema';
COMMIT;
