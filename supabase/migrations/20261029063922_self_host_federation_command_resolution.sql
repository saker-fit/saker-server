-- Applied-command recovery only. An unresolved response is not proof of
-- failure/non-delivery and never authorizes discarding or replacing an intent.
-- CLI-created forward candidate; local rollback acceptance remains required.
BEGIN;
DO $$BEGIN
 IF to_regclass('private.saker_federation_peer_cards')IS NULL THEN RAISE EXCEPTION 'Federation owner reads prerequisite required' USING ERRCODE='55000';END IF;
END $$;
CREATE FUNCTION public.saker_federation_resolve_command(p_owner uuid,p_session uuid,p_kind text,p_request uuid,p_command text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;origin text;home text;j jsonb;original json;op private.saker_federation_consent_operations;receipt jsonb;expected bigint;revision integer;activity private.saker_federation_activities;
BEGIN
 SELECT canonical_origin INTO origin FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 actor:=private.saker_federation_authorize(p_owner,p_session);
 IF p_kind IS NULL OR p_kind NOT IN('enable','disable','Follow','Accept','Reject','Undo')OR p_request IS NULL OR p_request::text!~'^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'OR p_command IS NULL OR octet_length(p_command)NOT BETWEEN 1 AND 16384 THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END IF;
 BEGIN
  original:=p_command::json;
  IF NOT private.saker_publication_unique_json(original)THEN RAISE EXCEPTION 'Duplicate fields';END IF;
  j:=original::jsonb;
 EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END;
 IF p_kind IN('enable','disable')THEN
  IF jsonb_typeof(j)IS DISTINCT FROM 'object'OR NOT j?&ARRAY['request_id','expected_epoch']OR jsonb_typeof(j->'request_id')IS DISTINCT FROM 'string'OR j->>'request_id'IS DISTINCT FROM p_request::text OR jsonb_typeof(j->'expected_epoch')IS DISTINCT FROM 'number'OR(j->>'expected_epoch')!~'^[0-9]+$' THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END IF;
  IF (j->>'expected_epoch')::numeric>9007199254740991 THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END IF;
  expected:=(j->>'expected_epoch')::bigint;
  IF p_kind='enable' THEN
   IF NOT j?&ARRAY['enabled','card_revision']OR j-ARRAY['request_id','expected_epoch','enabled','card_revision']<>'{}'::jsonb OR j->'enabled'IS DISTINCT FROM 'true'::jsonb OR jsonb_typeof(j->'card_revision')IS DISTINCT FROM 'number'OR(j->>'card_revision')!~'^[0-9]+$'THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END IF;
   IF(j->>'card_revision')::numeric NOT BETWEEN 1 AND 2147483647 THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END IF;
   revision:=(j->>'card_revision')::integer;
  ELSIF j-ARRAY['request_id','expected_epoch']<>'{}'::jsonb THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END IF;
  SELECT * INTO op FROM private.saker_federation_consent_operations WHERE actor_id=actor AND request_id=p_request;
  IF FOUND AND op.expected_epoch=expected AND op.enabled=(p_kind='enable')AND(p_kind='disable'OR op.card_revision=revision)THEN
   IF p_kind='enable' THEN receipt:=op.outcome;
   ELSE
    -- Current joined/uncertain counts may advance. The request and epoch remain
    -- the original disable's; no current card revision or send policy is used.
    IF EXISTS(SELECT 1 FROM private.saker_federation_revocations WHERE local_actor=actor AND request_id=p_request AND consent_epoch=(op.outcome->>'consent_epoch')::bigint)THEN
     receipt:=public.saker_federation_revocation_status(p_owner,p_session,p_request);
    END IF;
   END IF;
  END IF;
 ELSE
  j:=private.saker_federation_validate(p_command);
  home:=origin||'/federation/actors/'||actor::text;
  IF j->>'type'IS DISTINCT FROM p_kind OR j->>'actor'IS DISTINCT FROM home OR j->>'id'IS DISTINCT FROM origin||'/federation/activities/'||p_request::text THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END IF;
  SELECT * INTO activity FROM private.saker_federation_activities WHERE actor_uri=home AND activity_id=j->>'id';
  IF FOUND AND activity.body_text=p_command AND activity.body_sha256=encode(extensions.digest(convert_to(p_command,'UTF8'),'sha256'),'hex')THEN
   SELECT outcome INTO receipt FROM private.saker_federation_receipts WHERE local_actor=actor AND actor_uri=home AND activity_id=j->>'id';
  END IF;
 END IF;
 RETURN jsonb_build_object('federation_command_resolution_version',1,'kind',p_kind,'request_id',p_request,'state',CASE WHEN receipt IS NULL THEN 'unresolved'ELSE 'applied'END,'receipt',receipt);
END $$;
REVOKE ALL ON FUNCTION public.saker_federation_resolve_command(uuid,uuid,text,uuid,text)FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch;
GRANT EXECUTE ON FUNCTION public.saker_federation_resolve_command(uuid,uuid,text,uuid,text)TO saker_federation_executor;
COMMENT ON FUNCTION public.saker_federation_resolve_command(uuid,uuid,text,uuid,text)IS 'Live owner/session, positive-only exact-command recovery. Consent uses complete closed semantic fields; relationships require original bytes and digest. Disable returns current status of the matched original request. Unresolved includes absent or mismatched history and is never definitive failure, cancellation, or permission to discard/reissue.';
NOTIFY pgrst,'reload schema';
COMMIT;
