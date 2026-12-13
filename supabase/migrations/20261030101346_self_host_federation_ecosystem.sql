-- Disposable-local candidate (forward migration 46). Not applied by author; the
-- parent must execute scripts/release/self_host_federation_ecosystem_matrix.sql
-- in one rollback transaction on a disposable database before any acceptance.
-- Lists no production activation: loopback canonical origins only, no public
-- relay, no remote fetch, no official result authority. Ed25519 issuer
-- attestations are verified only by the API layer against operator-pinned keys.
BEGIN;
DO $$BEGIN
 IF to_regprocedure('public.saker_federation_resolve_command(uuid,uuid,text,uuid,text)')IS NULL OR to_regclass('private.saker_federation_peer_cards')IS NULL OR to_regclass('private.saker_federation_jobs')IS NULL OR to_regprocedure('private.saker_publication_current(uuid,uuid)')IS NULL THEN RAISE EXCEPTION 'Federation command resolution prerequisite required' USING ERRCODE='55000';END IF;
END $$;
ALTER TABLE private.saker_publication_operator_grants DROP CONSTRAINT saker_publication_operator_grants_capability_check;
ALTER TABLE private.saker_publication_operator_grants ADD CONSTRAINT saker_publication_operator_grants_capability_check CHECK(capability IN('reports_read','reports_triage','publications_moderate','federation_moderate'));
-- Publication activities may carry reviewed projections up to 256 KiB. The
-- inline size CHECKs were auto-named; derive them from the catalog. SHA CHECKs stay.
DO $$DECLARE c record;n integer:=0;BEGIN
 FOR c IN SELECT conrelid::regclass::text AS rel,conname FROM pg_constraint WHERE contype='c' AND conrelid IN('private.saker_federation_activities'::regclass,'private.saker_federation_outbox'::regclass)AND pg_get_constraintdef(oid)LIKE '%octet_length(body_text)%16384%' LOOP
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',c.rel,c.conname);n:=n+1;
 END LOOP;
 IF n<>2 THEN RAISE EXCEPTION 'Federation body size constraints not found' USING ERRCODE='55000';END IF;
END $$;
ALTER TABLE private.saker_federation_activities ADD CONSTRAINT saker_federation_activities_body_bytes CHECK(octet_length(body_text)BETWEEN 1 AND 262144);
ALTER TABLE private.saker_federation_outbox ADD CONSTRAINT saker_federation_outbox_body_bytes CHECK(octet_length(body_text)BETWEEN 1 AND 262144);
-- Sync storage admits the two new private entity types in their own domains
-- (older weight clients never receive goals). The push/pull/snapshot RPCs and
-- apply dispatch are widened near the end of this file; entity ids stay uuid.
-- The domain and entity allowlists below are the union of the self-host lineage and the
-- released line's names, so a database that already holds rows written by the released
-- capture layer still accepts this migration; the surviving sync implementation only
-- writes the self-host names.
ALTER TABLE private.sync_streams DROP CONSTRAINT sync_streams_domain_check;
ALTER TABLE private.sync_streams ADD CONSTRAINT sync_streams_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','nutrition','health','weight_goals','private_preferences','workout'));
ALTER TABLE private.sync_checkpoints DROP CONSTRAINT sync_checkpoints_domain_check;
ALTER TABLE private.sync_checkpoints ADD CONSTRAINT sync_checkpoints_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','nutrition','health','weight_goals','private_preferences','workout'));
ALTER TABLE private.sync_snapshot_sessions DROP CONSTRAINT sync_snapshot_sessions_domain_check;
ALTER TABLE private.sync_snapshot_sessions ADD CONSTRAINT sync_snapshot_sessions_domain_check CHECK (domain IN ('weight','water','workouts','custom_exercises','routines','planner','nutrition','health','weight_goals','private_preferences','workout'));
ALTER TABLE private.sync_entities DROP CONSTRAINT sync_entities_domain_type_check;
ALTER TABLE private.sync_entities ADD CONSTRAINT sync_entities_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='health' AND entity_type IN ('health_activity','health_summary')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session')) OR (domain='weight_goals' AND entity_type='weight_goal') OR (domain='private_preferences' AND entity_type='private_preference' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));
ALTER TABLE private.sync_changes DROP CONSTRAINT sync_changes_domain_type_check;
ALTER TABLE private.sync_changes ADD CONSTRAINT sync_changes_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='health' AND entity_type IN ('health_activity','health_summary')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session')) OR (domain='weight_goals' AND entity_type='weight_goal') OR (domain='private_preferences' AND entity_type='private_preference' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));
ALTER TABLE private.sync_receipts DROP CONSTRAINT sync_receipts_domain_type_check;
ALTER TABLE private.sync_receipts ADD CONSTRAINT sync_receipts_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='health' AND entity_type IN ('health_activity','health_summary')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session')) OR (domain='weight_goals' AND entity_type='weight_goal') OR (domain='private_preferences' AND entity_type='private_preference' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));
ALTER TABLE private.sync_snapshot_records DROP CONSTRAINT sync_snapshot_records_domain_type_check;
ALTER TABLE private.sync_snapshot_records ADD CONSTRAINT sync_snapshot_records_domain_type_check CHECK ((domain='weight' AND entity_type='weight_entry') OR (domain='water' AND entity_type='water_entry') OR (domain='workouts' AND entity_type='workout') OR (domain='custom_exercises' AND entity_type='custom_exercise') OR (domain='routines' AND entity_type='routine') OR (domain='health' AND entity_type IN ('health_activity','health_summary')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session','workout')) OR (domain='weight_goals' AND entity_type='weight_goal') OR (domain='private_preferences' AND entity_type='private_preference' OR (domain='workout' AND entity_type IN ('workout','routine','custom_exercise')) OR (domain='nutrition' AND entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) OR (domain='planner' AND entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))));

CREATE TABLE private.saker_federation_requests (
 principal uuid NOT NULL,
 request_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN('publish','withdraw','interact','block','rotate_key','erase','mark_notifications','defederate','trust_issuer')),
 input_sha256 text NOT NULL CHECK(input_sha256~'^[a-f0-9]{64}$'),
 outcome jsonb NOT NULL CHECK(jsonb_typeof(outcome)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(principal,request_id)
);
CREATE TABLE private.saker_federation_publication_consent (
 post_id uuid PRIMARY KEY,
 actor_id uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 request_id uuid NOT NULL UNIQUE,
 operation_id uuid NOT NULL,
 review_sha256 text NOT NULL CHECK(review_sha256~'^[a-f0-9]{64}$'),
 object_uri text NOT NULL UNIQUE CHECK(private.saker_federation_uri(object_uri)),
 kind text NOT NULL CHECK(kind IN('workout_summary','activity_summary','routine_template','comparison_summary','passport_result')),
 audience text NOT NULL CHECK(audience IN('public','followers')),
 revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
 body_sha256 text NOT NULL CHECK(body_sha256~'^[a-f0-9]{64}$'),
 state text NOT NULL CHECK(state IN('published','withdrawn')),
 epoch bigint NOT NULL DEFAULT 1 CHECK(epoch>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 withdrawn_at timestamptz,
 CHECK((state='withdrawn')=(withdrawn_at IS NOT NULL))
);
CREATE INDEX saker_federation_publication_consent_actor ON private.saker_federation_publication_consent(actor_id,state);
CREATE TABLE private.saker_federation_remote_objects (
 object_uri text PRIMARY KEY CHECK(private.saker_federation_uri(object_uri)),
 remote_actor text NOT NULL CHECK(private.saker_federation_uri(remote_actor)),
 kind text NOT NULL CHECK(kind IN('workout_summary','activity_summary','routine_template','comparison_summary','passport_result')),
 audience text NOT NULL CHECK(audience IN('public','followers')),
 body_text text NOT NULL CHECK(octet_length(body_text)BETWEEN 1 AND 262144),
 body_sha256 text NOT NULL CHECK(body_sha256~'^[a-f0-9]{64}$'),
 revision bigint NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
 published_at timestamptz,
 updated_at timestamptz,
 tombstoned_at timestamptz,
 issuer_verified boolean NOT NULL DEFAULT false,
 evidence_class text CHECK(evidence_class IN('self_claimed','device_correlated','issuer_verified')),
 issuer_attestation jsonb CHECK(issuer_attestation IS NULL OR jsonb_typeof(issuer_attestation)='object'),
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(encode(extensions.digest(convert_to(body_text,'UTF8'),'sha256'),'hex')=body_sha256),
 CHECK(NOT issuer_verified OR(kind='passport_result' AND issuer_attestation IS NOT NULL))
);
CREATE INDEX saker_federation_remote_objects_actor ON private.saker_federation_remote_objects(remote_actor);
CREATE INDEX saker_federation_remote_objects_received ON private.saker_federation_remote_objects(received_at DESC,object_uri);
CREATE TABLE private.saker_federation_remote_deliveries (
 local_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 object_uri text NOT NULL REFERENCES private.saker_federation_remote_objects(object_uri)ON DELETE CASCADE,
 activity_id text NOT NULL,
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(local_actor,object_uri)
);
CREATE TABLE private.saker_federation_remote_interactions (
 interaction_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 object_uri text NOT NULL CHECK(private.saker_federation_uri(object_uri)),
 remote_actor text NOT NULL CHECK(private.saker_federation_uri(remote_actor)),
 kind text NOT NULL CHECK(kind IN('like','undo_like','comment','delete_comment','flag')),
 activity_id text NOT NULL UNIQUE,
 target_activity_id text,
 comment_uri text CHECK(comment_uri IS NULL OR private.saker_federation_uri(comment_uri)),
 content text CHECK(content IS NULL OR char_length(content)<=2000),
 reason text CHECK(reason IS NULL OR reason IN('spam','harassment','hate','nudity','violence','self_harm','misinformation','impersonation','other')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 undone_at timestamptz
);
CREATE UNIQUE INDEX saker_federation_remote_comment_identity ON private.saker_federation_remote_interactions(comment_uri)WHERE kind='comment';
CREATE INDEX saker_federation_remote_interactions_object ON private.saker_federation_remote_interactions(object_uri,kind);
CREATE TABLE private.saker_federation_local_interactions (
 local_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 request_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN('like','undo_like','comment','delete_comment','flag')),
 object_uri text NOT NULL CHECK(private.saker_federation_uri(object_uri)),
 activity_id text NOT NULL UNIQUE,
 comment_uri text,
 body_text text NOT NULL CHECK(octet_length(body_text)BETWEEN 1 AND 262144),
 outcome jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 undone_at timestamptz,
 PRIMARY KEY(local_actor,request_id)
);
CREATE INDEX saker_federation_local_interactions_object ON private.saker_federation_local_interactions(local_actor,object_uri);
CREATE TABLE private.saker_federation_notifications (
 notification_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 recipient_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN('remote_like','remote_comment','remote_follow_request','remote_follow_accepted','remote_flag','remote_object_deleted')),
 object_uri text,
 remote_actor text NOT NULL,
 interaction_id uuid REFERENCES private.saker_federation_remote_interactions(interaction_id)ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 read_at timestamptz
);
CREATE INDEX saker_federation_notifications_recipient ON private.saker_federation_notifications(recipient_actor,created_at DESC,notification_id);
CREATE TABLE private.saker_federation_blocks (
 local_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 blocked_actor text NOT NULL CHECK(private.saker_federation_uri(blocked_actor)),
 request_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(local_actor,blocked_actor)
);
CREATE TABLE private.saker_federation_defederated_origins (
 origin text PRIMARY KEY CHECK(origin~'^(https://[a-z0-9][a-z0-9.-]*[a-z0-9](:[1-9][0-9]{0,4})?|http://127[.]0[.]0[.]1:5[7-9][0-9]{3})$'),
 request_id uuid NOT NULL,
 reason text CHECK(reason IS NULL OR char_length(reason)<=1000),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE private.saker_federation_issuers (
 issuer_uri text PRIMARY KEY CHECK(private.saker_federation_uri(issuer_uri)),
 key_id text NOT NULL UNIQUE,
 public_key_pem text NOT NULL CHECK(octet_length(public_key_pem)BETWEEN 1 AND 1024),
 key_sha256 text NOT NULL CHECK(key_sha256~'^[a-f0-9]{64}$'),
 enabled boolean NOT NULL DEFAULT false,
 request_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(left(key_id,char_length(issuer_uri)+5)=issuer_uri||'#key-' AND substr(key_id,char_length(issuer_uri)+6)~'^[1-9][0-9]{0,8}$')
);
CREATE TABLE private.saker_federation_local_key_history (
 actor_id uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 key_epoch bigint NOT NULL CHECK(key_epoch>0),
 key_id text NOT NULL CHECK(octet_length(key_id)BETWEEN 1 AND 2048),
 key_sha256 text NOT NULL CHECK(key_sha256~'^[a-f0-9]{64}$'),
 public_key_pem text NOT NULL CHECK(octet_length(public_key_pem)BETWEEN 1 AND 1024),
 retired_at timestamptz NOT NULL,
 PRIMARY KEY(actor_id,key_epoch)
);
CREATE TABLE private.saker_federation_peer_key_history (
 actor_uri text NOT NULL CHECK(private.saker_federation_uri(actor_uri)),
 key_epoch bigint NOT NULL CHECK(key_epoch>0),
 key_id text NOT NULL CHECK(octet_length(key_id)BETWEEN 1 AND 2048),
 key_sha256 text NOT NULL CHECK(key_sha256~'^[a-f0-9]{64}$'),
 public_key_pem text NOT NULL CHECK(octet_length(public_key_pem)BETWEEN 1 AND 1024),
 retired_at timestamptz NOT NULL,
 PRIMARY KEY(actor_uri,key_epoch)
);
CREATE TABLE private.saker_federation_remote_reports (
 report_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 recipient_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 remote_actor text NOT NULL,
 object_uri text NOT NULL,
 reason text NOT NULL CHECK(reason IN('spam','harassment','hate','nudity','violence','self_harm','misinformation','impersonation','other')),
 note text NOT NULL CHECK(char_length(note)<=1000),
 activity_id text NOT NULL UNIQUE,
 status text NOT NULL DEFAULT 'open' CHECK(status IN('open','reviewed','dismissed')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE private.saker_federation_account_tombstones (
 local_actor uuid PRIMARY KEY REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 request_id uuid NOT NULL,
 activity_id text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['requests','publication_consent','remote_objects','remote_deliveries','remote_interactions','local_interactions','notifications','blocks','defederated_origins','issuers','local_key_history','peer_key_history','remote_reports','account_tombstones']LOOP
  EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY','saker_federation_'||t);
  EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch','saker_federation_'||t);
 END LOOP;
END $$;
COMMENT ON TABLE private.saker_federation_publication_consent IS 'Per-post federation consent head. Frozen outbound bytes live in activities/outbox; this row only records the latest reviewed revision and withdrawal state.';
COMMENT ON TABLE private.saker_federation_remote_objects IS 'Remote publication bytes as received, kept after tombstone for audit only. issuer_verified is never accepted from the wire; it is set only through an operator-pinned issuer key check.';
COMMENT ON TABLE private.saker_federation_requests IS 'Immutable per-principal request outcomes for idempotent federation commands. Identical replay returns the stored outcome; changed inputs conflict.';
COMMENT ON TABLE private.saker_federation_issuers IS 'Operator custody of synthetic result issuer keys. Pinning a key is not official result authority outside the disposable rehearsal.';

CREATE FUNCTION private.saker_federation_origin(p_uri text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$SELECT substring(p_uri FROM '^(https?://[^/]+)')$$;
CREATE FUNCTION private.saker_federation_path(p_uri text,p_kind text)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT COALESCE(p_kind IN('actors','objects','activities','comments')AND private.saker_federation_uri(p_uri)AND p_uri~('^https?://[^/]+/federation/'||p_kind||'/[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'),false)
$$;
CREATE FUNCTION private.saker_federation_content_context()
RETURNS jsonb LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$SELECT '["https://www.w3.org/ns/activitystreams",{"saker":"https://saker.fit/ns/publication/v1#"}]'::jsonb$$;
CREATE FUNCTION private.saker_federation_instant(p_value jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE v text;BEGIN
 IF jsonb_typeof(p_value)IS DISTINCT FROM 'string' THEN RETURN false;END IF;
 v:=p_value#>>'{}';
 IF v!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{3})?Z$' OR v LIKE '0000-%' THEN RETURN false;END IF;
 RETURN to_char(v::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS')=left(v,19);
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
CREATE FUNCTION private.saker_federation_date(p_value jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE v text;BEGIN
 IF jsonb_typeof(p_value)IS DISTINCT FROM 'string' THEN RETURN false;END IF;
 v:=p_value#>>'{}';
 IF v!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR v LIKE '0000-%' THEN RETURN false;END IF;
 RETURN to_char(v::date,'YYYY-MM-DD')=v;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
CREATE FUNCTION private.saker_federation_text(p_value jsonb,p_min integer,p_max integer)
RETURNS boolean LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT COALESCE(jsonb_typeof(p_value)='string' AND char_length(p_value#>>'{}')BETWEEN p_min AND p_max AND translate(p_value#>>'{}',E'\t\n\r','')!~'[[:cntrl:]]',false)
$$;
CREATE FUNCTION private.saker_federation_time(p_value timestamptz)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$SELECT to_char(p_value AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')$$;
CREATE FUNCTION private.saker_federation_micros(p_value timestamptz)
RETURNS bigint LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$SELECT (extract(epoch FROM p_value)*1000000)::bigint$$;
CREATE FUNCTION private.saker_federation_cursor(p_limit integer,p_before text)
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR(p_before IS NOT NULL AND(octet_length(p_before)>2100 OR p_before!~'^[0-9]{1,18}[|][!-~]{1,2048}$'))THEN RAISE EXCEPTION 'Invalid federation read window' USING ERRCODE='22023';END IF;
END $$;
-- Canonical Node SPKI PEM export of an Ed25519 key; digest is SHA256 of SPKI DER,
-- matching the existing peers/local_keys key_sha256 convention.
CREATE FUNCTION private.saker_federation_key_digest(p_pem text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE der bytea;BEGIN
 IF p_pem IS NULL OR p_pem!~'^-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=\n-----END PUBLIC KEY-----\n$' THEN RAISE EXCEPTION 'Invalid Ed25519 public key' USING ERRCODE='22023';END IF;
 der:=decode(substr(p_pem,28,60),'base64');
 IF octet_length(der)<>44 OR substr(der,1,12)<>'\x302a300506032b6570032100'::bytea THEN RAISE EXCEPTION 'Invalid Ed25519 public key' USING ERRCODE='22023';END IF;
 RETURN encode(extensions.digest(der,'sha256'),'hex');
END $$;
CREATE FUNCTION private.saker_federation_request_replay(p_principal uuid,p_request uuid,p_kind text,p_input jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE v_row private.saker_federation_requests;v_hash text;BEGIN
 IF p_principal IS NULL OR p_request IS NULL OR p_request::text!~'^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' OR p_input IS NULL OR p_kind IS NULL THEN RAISE EXCEPTION 'Invalid federation request' USING ERRCODE='22023';END IF;
 v_hash:=encode(extensions.digest(convert_to(jsonb_build_object('kind',p_kind,'input',p_input)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO v_row FROM private.saker_federation_requests WHERE principal=p_principal AND request_id=p_request FOR UPDATE;
 IF FOUND THEN
  IF v_row.kind IS DISTINCT FROM p_kind OR v_row.input_sha256 IS DISTINCT FROM v_hash THEN RAISE EXCEPTION 'Federation request conflict' USING ERRCODE='23505';END IF;
  RETURN v_row.outcome;
 END IF;
 -- Withdrawal-class commands stay available at the bounded request budget.
 IF p_kind NOT IN('withdraw','block','erase')AND(SELECT count(*)FROM private.saker_federation_requests WHERE principal=p_principal)>=65536 THEN RAISE EXCEPTION 'Federation request quota exceeded' USING ERRCODE='54000';END IF;
 RETURN NULL;
END $$;
CREATE FUNCTION private.saker_federation_request_record(p_principal uuid,p_request uuid,p_kind text,p_input jsonb,p_outcome jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 INSERT INTO private.saker_federation_requests(principal,request_id,kind,input_sha256,outcome)
 VALUES(p_principal,p_request,p_kind,encode(extensions.digest(convert_to(jsonb_build_object('kind',p_kind,'input',p_input)::text,'UTF8'),'sha256'),'hex'),p_outcome);
 RETURN p_outcome;
END $$;
CREATE FUNCTION private.saker_federation_refused(p_actor uuid,p_remote text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM private.saker_federation_blocks b WHERE b.local_actor=p_actor AND b.blocked_actor=p_remote)
 OR EXISTS(SELECT 1 FROM private.saker_federation_defederated_origins d WHERE d.origin=private.saker_federation_origin(p_remote))
$$;
CREATE FUNCTION private.saker_federation_follows(p_actor uuid,p_follower text,p_followed text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM private.saker_federation_relationships r WHERE r.local_actor=p_actor AND r.state='accepted' AND r.original_follow->>'actor'=p_follower AND r.original_follow->>'object'=p_followed)
$$;
CREATE FUNCTION private.saker_federation_home(p_actor uuid)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT s.canonical_origin||'/federation/actors/'||p_actor::text FROM private.saker_federation_settings s WHERE s.singleton
$$;
CREATE FUNCTION private.saker_federation_visible(p_actor uuid,p_object text)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 -- A followers-only body is the author's latest revision shared by every local
 -- recipient, so reading it needs a current accepted follow: a historical
 -- delivery alone would let a former follower read revisions never sent to it.
 SELECT EXISTS(SELECT 1 FROM private.saker_federation_remote_objects o WHERE o.object_uri=p_object AND NOT private.saker_federation_refused(p_actor,o.remote_actor)
  AND(private.saker_federation_follows(p_actor,private.saker_federation_home(p_actor),o.remote_actor)
   OR(o.audience='public' AND EXISTS(SELECT 1 FROM private.saker_federation_remote_deliveries d WHERE d.local_actor=p_actor AND d.object_uri=o.object_uri))))
$$;
-- Counts never include other local users' interactions: only inbound remote
-- interactions on the object plus this owner's own outcomes.
CREATE FUNCTION private.saker_federation_item(p_actor uuid,p_object text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('object_uri',o.object_uri,'remote_actor',o.remote_actor,'kind',o.kind,'audience',o.audience,'revision',o.revision,
  'published_at',private.saker_federation_time(o.published_at),'updated_at',private.saker_federation_time(o.updated_at),'tombstoned_at',private.saker_federation_time(o.tombstoned_at),
  'issuer_verified',o.issuer_verified,'body_text',CASE WHEN o.tombstoned_at IS NULL THEN o.body_text END,
  'like_count',(SELECT count(*)FROM private.saker_federation_remote_interactions i WHERE i.object_uri=o.object_uri AND i.kind='like' AND i.undone_at IS NULL)+(SELECT count(*)FROM private.saker_federation_local_interactions l WHERE l.local_actor=p_actor AND l.object_uri=o.object_uri AND l.kind='like' AND l.undone_at IS NULL),
  'comment_count',(SELECT count(*)FROM private.saker_federation_remote_interactions i WHERE i.object_uri=o.object_uri AND i.kind='comment' AND i.undone_at IS NULL)+(SELECT count(*)FROM private.saker_federation_local_interactions l WHERE l.local_actor=p_actor AND l.object_uri=o.object_uri AND l.kind='comment' AND l.undone_at IS NULL),
  'liked_by_me',EXISTS(SELECT 1 FROM private.saker_federation_local_interactions l WHERE l.local_actor=p_actor AND l.object_uri=o.object_uri AND l.kind='like' AND l.undone_at IS NULL),
  'card',private.saker_federation_peer_card_view(o.remote_actor))
 FROM private.saker_federation_remote_objects o WHERE o.object_uri=p_object
$$;
CREATE FUNCTION private.saker_federation_operator(p_operator uuid,p_session uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 PERFORM private.saker_federation_executor();
 PERFORM 1 FROM auth.users WHERE id=p_operator AND NOT is_anonymous AND deleted_at IS NULL AND(banned_until IS NULL OR banned_until<=now())FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Federation operator unavailable' USING ERRCODE='42501';END IF;
 PERFORM 1 FROM auth.sessions WHERE id=p_session AND user_id=p_operator AND(not_after IS NULL OR not_after>now())FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Federation operator session unavailable' USING ERRCODE='42501';END IF;
 PERFORM 1 FROM private.saker_publication_operator_grants WHERE operator_id=p_operator AND capability='federation_moderate' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Federation operator capability required' USING ERRCODE='42501';END IF;
END $$;

-- Publication projections. The three existing kinds keep their exact reviewed
-- validator; comparison_summary and passport_result are new closed shapes.
ALTER FUNCTION private.saker_publication_validate(text)RENAME TO saker_publication_validate_base;
-- Versioned catalog keys (<id>@<n>): strip only a well-formed version suffix so
-- the unchanged base validator still checks the <id> grammar strictly.
CREATE FUNCTION private.saker_publication_unversion(p jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE v_items jsonb;BEGIN
 IF jsonb_typeof(p)IS DISTINCT FROM 'object' THEN RETURN p;END IF;
 IF p->>'kind'='workout_summary' AND jsonb_typeof(p->'exercise_references')='array' THEN
  SELECT jsonb_agg(CASE WHEN jsonb_typeof(x.e)='object' AND x.e->>'kind'='catalog' AND jsonb_typeof(x.e->'key')='string' AND x.e->>'key'~'@[1-9][0-9]{0,8}$'
   THEN jsonb_set(x.e,'{key}',to_jsonb(regexp_replace(x.e->>'key','@[1-9][0-9]{0,8}$','')))ELSE x.e END ORDER BY x.n)INTO v_items
  FROM jsonb_array_elements(p->'exercise_references')WITH ORDINALITY AS x(e,n);
  RETURN jsonb_set(p,'{exercise_references}',COALESCE(v_items,'[]'::jsonb));
 ELSIF p->>'kind'='routine_template' AND jsonb_typeof(p->'exercises')='array' THEN
  SELECT jsonb_agg(CASE WHEN jsonb_typeof(x.e)='object' AND jsonb_typeof(x.e->'definition')='object' AND x.e#>>'{definition,kind}'='catalog' AND jsonb_typeof(x.e#>'{definition,key}')='string' AND x.e#>>'{definition,key}'~'@[1-9][0-9]{0,8}$'
   THEN jsonb_set(x.e,'{definition,key}',to_jsonb(regexp_replace(x.e#>>'{definition,key}','@[1-9][0-9]{0,8}$','')))ELSE x.e END ORDER BY x.n)INTO v_items
  FROM jsonb_array_elements(p->'exercises')WITH ORDINALITY AS x(e,n);
  RETURN jsonb_set(p,'{exercises}',COALESCE(v_items,'[]'::jsonb));
 END IF;
 RETURN p;
END $$;
CREATE FUNCTION private.saker_federation_projection(p jsonb,p_inbound boolean)
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE v_kind text:=p->>'kind';v_item jsonb;v_ok boolean;v_issuer text;BEGIN
 IF jsonb_typeof(p)IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid publication projection' USING ERRCODE='22023';END IF;
 IF v_kind IN('workout_summary','activity_summary','routine_template')THEN
  PERFORM private.saker_publication_validate_base(jsonb_build_object('publication_version',1,'caption','','audience','public','projection',private.saker_publication_unversion(p),'media','[]'::jsonb)::text);
  RETURN;
 ELSIF v_kind='comparison_summary' THEN
  v_ok:=COALESCE(p?&ARRAY['schema_version','kind','metrics_version','evidence_class','taxonomy_version','window','algorithm_version','metrics']
   AND p-ARRAY['schema_version','kind','metrics_version','evidence_class','taxonomy_version','window','algorithm_version','metrics']='{}'::jsonb
   AND p->'schema_version'='1'::jsonb AND p->'metrics_version'='1'::jsonb AND p->'evidence_class'='"self_claimed"'::jsonb AND p->'taxonomy_version'='1'::jsonb AND p->'algorithm_version'='1'::jsonb
   AND jsonb_typeof(p->'window')='object' AND(p->'window')?&ARRAY['start','end'] AND(p->'window')-ARRAY['start','end']='{}'::jsonb
   AND private.saker_federation_date(p#>'{window,start}')AND private.saker_federation_date(p#>'{window,end}')AND p#>>'{window,start}'<=p#>>'{window,end}'
   AND jsonb_typeof(p->'metrics')='array' AND jsonb_array_length(p->'metrics')BETWEEN 1 AND 50,false);
  IF NOT v_ok THEN RAISE EXCEPTION 'Invalid comparison projection' USING ERRCODE='22023';END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p->'metrics')LOOP
   v_ok:=COALESCE(jsonb_typeof(v_item)='object' AND v_item?&ARRAY['exercise','metric','value','unit'] AND v_item-ARRAY['exercise','metric','value','unit']='{}'::jsonb
    AND jsonb_typeof(v_item->'exercise')='object' AND(v_item->'exercise')?&ARRAY['kind','namespace','key'] AND(v_item->'exercise')-ARRAY['kind','namespace','key']='{}'::jsonb
    AND v_item#>'{exercise,kind}'='"catalog"'::jsonb AND jsonb_typeof(v_item#>'{exercise,namespace}')='string' AND length(v_item#>>'{exercise,namespace}')<=1024
    AND v_item#>>'{exercise,namespace}'~'^https://([a-z0-9][a-z0-9.-]*|\[[0-9a-f:]+\])/catalog/exercises$'
    AND jsonb_typeof(v_item#>'{exercise,key}')='string' AND v_item#>>'{exercise,key}'~'^[A-Za-z0-9][A-Za-z0-9._-]{0,199}(@[1-9][0-9]{0,8})?$'
    AND((v_item->'metric'='"sessions"'::jsonb AND v_item->'unit'='"count"'::jsonb AND private.saker_publication_number(v_item->'value',1000000))
     OR(v_item->'metric' IN('"best_1rm_kg"'::jsonb,'"volume_kg"'::jsonb)AND v_item->'unit'='"kg"'::jsonb AND private.saker_publication_number(v_item->'value',1000000000000,false))),false);
   IF NOT v_ok THEN RAISE EXCEPTION 'Invalid comparison metric' USING ERRCODE='22023';END IF;
  END LOOP;
 ELSIF v_kind='passport_result' THEN
  v_issuer:=p#>>'{event,issuer}';
  -- Senders may only claim self_claimed/device_correlated. Inbound
  -- issuer_verified is only a claim; storage recomputes it from a pinned key.
  v_ok:=COALESCE(p?&ARRAY['schema_version','kind','metrics_version','evidence_class','event','result','issuer_attestation']
   AND p-ARRAY['schema_version','kind','metrics_version','evidence_class','event','result','issuer_attestation']='{}'::jsonb
   AND p->'schema_version'='1'::jsonb AND p->'metrics_version'='1'::jsonb
   AND(p->'evidence_class' IN('"self_claimed"'::jsonb,'"device_correlated"'::jsonb)OR(p_inbound AND p->'evidence_class'='"issuer_verified"'::jsonb))
   AND jsonb_typeof(p->'event')='object' AND(p->'event')?&ARRAY['issuer','event_id','name','date'] AND(p->'event')-ARRAY['issuer','event_id','name','date']='{}'::jsonb
   AND jsonb_typeof(p#>'{event,issuer}')='string' AND private.saker_federation_uri(v_issuer)
   AND jsonb_typeof(p#>'{event,event_id}')='string' AND left(p#>>'{event,event_id}',char_length(v_issuer)+8)=v_issuer||'/events/' AND substr(p#>>'{event,event_id}',char_length(v_issuer)+9)~'^[A-Za-z0-9._-]{1,128}$'
   AND private.saker_federation_text(p#>'{event,name}',1,200)AND btrim(p#>>'{event,name}')<>'' AND p#>>'{event,name}'!~'[[:cntrl:]]' AND private.saker_federation_date(p#>'{event,date}')
   AND jsonb_typeof(p->'result')='object' AND(p->'result')?&ARRAY['metric','value'] AND(p->'result')-ARRAY['metric','value']='{}'::jsonb
   AND((p#>'{result,metric}'='"reps"'::jsonb AND private.saker_publication_number(p#>'{result,value}',1000000))
    OR(p#>'{result,metric}' IN('"time_s"'::jsonb,'"distance_m"'::jsonb,'"weight_kg"'::jsonb)AND private.saker_publication_number(p#>'{result,value}',1000000000,false)))
   AND(p->'issuer_attestation'='null'::jsonb OR(jsonb_typeof(p->'issuer_attestation')='object' AND(p->'issuer_attestation')?&ARRAY['key_id','signature'] AND(p->'issuer_attestation')-ARRAY['key_id','signature']='{}'::jsonb
    AND jsonb_typeof(p#>'{issuer_attestation,key_id}')='string' AND left(p#>>'{issuer_attestation,key_id}',char_length(v_issuer)+5)=v_issuer||'#key-' AND substr(p#>>'{issuer_attestation,key_id}',char_length(v_issuer)+6)~'^[1-9][0-9]{0,8}$'
    AND jsonb_typeof(p#>'{issuer_attestation,signature}')='string' AND p#>>'{issuer_attestation,signature}'~'^[A-Za-z0-9_-]{86}$')),false);
  IF NOT v_ok THEN RAISE EXCEPTION 'Invalid passport projection' USING ERRCODE='22023';END IF;
 ELSE RAISE EXCEPTION 'Unsupported publication projection' USING ERRCODE='22023';END IF;
END $$;
CREATE FUNCTION private.saker_publication_validate(p_text text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE v_json jsonb;BEGIN
 IF p_text IS NULL OR octet_length(p_text)NOT BETWEEN 1 AND 262144 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023';END IF;
 v_json:=p_text::jsonb;
 IF jsonb_typeof(v_json)='object' AND jsonb_typeof(v_json->'projection')='object' AND COALESCE(v_json#>>'{projection,kind}' IN('comparison_summary','passport_result'),false)THEN
  IF NOT private.saker_publication_unique_json(p_text::json)THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023';END IF;
  -- Reuse the exact envelope/caption/media rules with a neutral projection.
  PERFORM private.saker_publication_validate_base(jsonb_set(v_json,'{projection}','{"schema_version":1,"kind":"workout_summary","metrics_version":"external-load-volume-v1","evidence_class":"self_claimed"}'::jsonb)::text);
  PERFORM private.saker_federation_projection(v_json->'projection',false);
  RETURN v_json;
 END IF;
 IF jsonb_typeof(v_json)='object' AND private.saker_publication_unversion(v_json->'projection')IS DISTINCT FROM v_json->'projection' THEN
  IF NOT private.saker_publication_unique_json(p_text::json)THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023';END IF;
  PERFORM private.saker_publication_validate_base(jsonb_set(v_json,'{projection}',private.saker_publication_unversion(v_json->'projection'))::text);
  RETURN v_json;
 END IF;
 RETURN private.saker_publication_validate_base(p_text);
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023';
END $$;

-- Strict content/interaction profile (contract section 1.1/1.2). Returns
-- {"kind","target","activity"}; every failure is 22023 without detail.
CREATE FUNCTION private.saker_federation_validate_content(p_body text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE v_original json;j jsonb;o jsonb;m jsonb;v_actor text;v_type text;v_kind text;v_target text;v_pub constant text:='https://www.w3.org/ns/activitystreams#Public';v_followers text;v_entry jsonb;v_remote integer:=0;
 v_keys constant text[]:=ARRAY['@context','id','type','actor','object','to'];v_ok boolean:=false;
BEGIN
 IF p_body IS NULL OR octet_length(p_body)NOT BETWEEN 1 AND 262144 THEN RAISE EXCEPTION 'Invalid federation content';END IF;
 v_original:=p_body::json;
 IF NOT private.saker_publication_unique_json(v_original)THEN RAISE EXCEPTION 'Duplicate federation fields';END IF;
 j:=v_original::jsonb;
 IF NOT COALESCE(jsonb_typeof(j)='object' AND j?&v_keys AND j->'@context'=private.saker_federation_content_context()
  AND jsonb_typeof(j->'type')='string' AND jsonb_typeof(j->'actor')='string' AND private.saker_federation_path(j->>'actor','actors')
  AND jsonb_typeof(j->'id')='string' AND private.saker_federation_path(j->>'id','activities')
  AND private.saker_federation_origin(j->>'id')=private.saker_federation_origin(j->>'actor')
  AND jsonb_typeof(j->'to')='array' AND jsonb_array_length(j->'to')BETWEEN 1 AND 2,false)THEN RAISE EXCEPTION 'Invalid federation content envelope';END IF;
 v_actor:=j->>'actor';v_type:=j->>'type';v_followers:=v_actor||'/followers';o:=j->'object';
 FOR v_entry IN SELECT value FROM jsonb_array_elements(j->'to')LOOP
  IF jsonb_typeof(v_entry)IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'Invalid federation audience';END IF;
  IF v_entry#>>'{}' NOT IN(v_pub,v_followers)THEN
   IF NOT private.saker_federation_path(v_entry#>>'{}','actors')OR v_entry#>>'{}'=v_actor THEN RAISE EXCEPTION 'Invalid federation audience';END IF;
   v_remote:=v_remote+1;
  END IF;
 END LOOP;
 IF v_remote>1 OR(SELECT count(DISTINCT value)FROM jsonb_array_elements(j->'to'))<>jsonb_array_length(j->'to')THEN RAISE EXCEPTION 'Invalid federation audience';END IF;
 IF v_type IN('Create','Update')AND jsonb_typeof(o)='object' AND o?'saker:publication' THEN
  v_kind:=CASE v_type WHEN 'Create' THEN 'publish_create' ELSE 'publish_update' END;m:=o->'saker:publication';
  v_ok:=COALESCE(jsonb_array_length(j->'to')=1 AND j#>>'{to,0}' IN(v_pub,v_followers)
   AND(NOT j?'cc' OR(j->'cc'=jsonb_build_array(v_followers)AND j#>>'{to,0}'=v_pub))
   AND j-ARRAY['@context','id','type','actor','object','to','cc']='{}'::jsonb
   AND o?&ARRAY['id','type','attributedTo','to','published','content','saker:publication']
   AND o-ARRAY['id','type','attributedTo','to','published','updated','content','saker:publication']='{}'::jsonb
   AND(v_type='Update')=(o?'updated')
   AND o->'type'='"Note"'::jsonb AND o->'attributedTo'=to_jsonb(v_actor)AND o->'to'=j->'to'
   AND jsonb_typeof(o->'id')='string' AND private.saker_federation_path(o->>'id','objects')AND private.saker_federation_origin(o->>'id')=private.saker_federation_origin(v_actor)
   AND private.saker_federation_instant(o->'published')AND(NOT o?'updated' OR private.saker_federation_instant(o->'updated'))
   AND private.saker_federation_text(o->'content',0,5000)
   AND jsonb_typeof(m)='object' AND m?&ARRAY['schema_version','kind','revision','instance_id','projection','metrics_version']
   AND m-ARRAY['schema_version','kind','revision','instance_id','projection','metrics_version','local_date']='{}'::jsonb
   AND m->'schema_version'='1'::jsonb AND m->'metrics_version'='1'::jsonb
   AND private.saker_publication_number(m->'revision',9007199254740991)AND(m->>'revision')::numeric>=1
   AND jsonb_typeof(m->'instance_id')='string' AND m->>'instance_id'~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
   AND jsonb_typeof(m->'kind')='string' AND m->>'kind' IN('workout_summary','activity_summary','routine_template','comparison_summary','passport_result')
   AND jsonb_typeof(m->'projection')='object' AND m#>>'{projection,kind}'=m->>'kind'
   AND(NOT m?'local_date' OR m->'local_date'='null'::jsonb OR private.saker_federation_date(m->'local_date')),false);
  IF v_ok THEN PERFORM private.saker_federation_projection(m->'projection',true);END IF;
  v_target:=o->>'id';
 ELSIF v_type='Create' AND jsonb_typeof(o)='object' AND o?'saker:comment' THEN
  v_kind:='comment';
  v_ok:=COALESCE(v_remote=1 AND jsonb_array_length(j->'to')=1 AND j-v_keys='{}'::jsonb
   AND o?&ARRAY['id','type','attributedTo','inReplyTo','to','published','content','saker:comment']
   AND o-ARRAY['id','type','attributedTo','inReplyTo','to','published','content','saker:comment']='{}'::jsonb
   AND o->'type'='"Note"'::jsonb AND o->'attributedTo'=to_jsonb(v_actor)AND o->'to'=j->'to'
   AND jsonb_typeof(o->'id')='string' AND private.saker_federation_path(o->>'id','comments')AND private.saker_federation_origin(o->>'id')=private.saker_federation_origin(v_actor)
   AND jsonb_typeof(o->'inReplyTo')='string' AND private.saker_federation_path(o->>'inReplyTo','objects')AND private.saker_federation_origin(o->>'inReplyTo')=private.saker_federation_origin(j#>>'{to,0}')
   AND private.saker_federation_instant(o->'published')AND private.saker_federation_text(o->'content',1,2000)AND btrim(o->>'content')<>''
   AND o->'saker:comment'='{"schema_version":1}'::jsonb,false);
  v_target:=o->>'inReplyTo';
 ELSIF v_type='Delete' AND jsonb_typeof(o)='string' THEN
  v_kind:='actor_delete';
  v_ok:=COALESCE(o#>>'{}'=v_actor AND j->'to'=jsonb_build_array(v_pub)AND j-v_keys='{}'::jsonb,false);
  v_target:=v_actor;
 ELSIF v_type='Delete' AND jsonb_typeof(o)='object' AND o?'saker:publication' THEN
  v_kind:='publish_delete';m:=o->'saker:publication';
  v_ok:=COALESCE(jsonb_array_length(j->'to')=1 AND j#>>'{to,0}' IN(v_pub,v_followers)
   AND(NOT j?'cc' OR(j->'cc'=jsonb_build_array(v_followers)AND j#>>'{to,0}'=v_pub))
   AND j-ARRAY['@context','id','type','actor','object','to','cc']='{}'::jsonb
   AND o?&ARRAY['id','type','formerType','attributedTo','to','deleted','saker:publication']
   AND o-ARRAY['id','type','formerType','attributedTo','to','deleted','saker:publication']='{}'::jsonb
   AND o->'type'='"Tombstone"'::jsonb AND o->'formerType'='"Note"'::jsonb AND o->'attributedTo'=to_jsonb(v_actor)AND o->'to'=j->'to'
   AND jsonb_typeof(o->'id')='string' AND private.saker_federation_path(o->>'id','objects')AND private.saker_federation_origin(o->>'id')=private.saker_federation_origin(v_actor)
   AND private.saker_federation_instant(o->'deleted')
   AND jsonb_typeof(m)='object' AND m?&ARRAY['schema_version','kind','revision','instance_id'] AND m-ARRAY['schema_version','kind','revision','instance_id']='{}'::jsonb
   AND m->'schema_version'='1'::jsonb AND private.saker_publication_number(m->'revision',9007199254740991)AND(m->>'revision')::numeric>=1
   AND jsonb_typeof(m->'instance_id')='string' AND m->>'instance_id'~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
   AND jsonb_typeof(m->'kind')='string' AND m->>'kind' IN('workout_summary','activity_summary','routine_template','comparison_summary','passport_result'),false);
  v_target:=o->>'id';
 ELSIF v_type='Delete' AND jsonb_typeof(o)='object' THEN
  v_kind:='delete_comment';
  v_ok:=COALESCE(v_remote=1 AND jsonb_array_length(j->'to')=1 AND j-v_keys='{}'::jsonb
   AND o?&ARRAY['id','type','formerType','inReplyTo','deleted'] AND o-ARRAY['id','type','formerType','inReplyTo','deleted']='{}'::jsonb
   AND o->'type'='"Tombstone"'::jsonb AND o->'formerType'='"Note"'::jsonb
   AND jsonb_typeof(o->'id')='string' AND private.saker_federation_path(o->>'id','comments')AND private.saker_federation_origin(o->>'id')=private.saker_federation_origin(v_actor)
   AND jsonb_typeof(o->'inReplyTo')='string' AND private.saker_federation_path(o->>'inReplyTo','objects')AND private.saker_federation_origin(o->>'inReplyTo')=private.saker_federation_origin(j#>>'{to,0}')
   AND private.saker_federation_instant(o->'deleted'),false);
  v_target:=o->>'inReplyTo';
 ELSIF v_type='Like' THEN
  v_kind:='like';
  v_ok:=COALESCE(v_remote=1 AND jsonb_array_length(j->'to')=1 AND j-v_keys='{}'::jsonb AND jsonb_typeof(o)='string'
   AND private.saker_federation_path(o#>>'{}','objects')AND private.saker_federation_origin(o#>>'{}')=private.saker_federation_origin(j#>>'{to,0}'),false);
  v_target:=o#>>'{}';
 ELSIF v_type='Undo' THEN
  v_kind:='undo_like';
  v_ok:=COALESCE(v_remote=1 AND jsonb_array_length(j->'to')=1 AND j-v_keys='{}'::jsonb AND jsonb_typeof(o)='object' AND o?&v_keys AND o-v_keys='{}'::jsonb
   AND o->'@context'=j->'@context' AND o->'type'='"Like"'::jsonb AND o->'actor'=j->'actor' AND o->'to'=j->'to'
   AND jsonb_typeof(o->'id')='string' AND private.saker_federation_path(o->>'id','activities')AND private.saker_federation_origin(o->>'id')=private.saker_federation_origin(v_actor)AND o->>'id'<>j->>'id'
   AND jsonb_typeof(o->'object')='string' AND private.saker_federation_path(o->>'object','objects')AND private.saker_federation_origin(o->>'object')=private.saker_federation_origin(j#>>'{to,0}'),false);
  v_target:=o->>'object';
 ELSIF v_type='Flag' THEN
  v_kind:='flag';
  v_ok:=COALESCE(v_remote=1 AND jsonb_array_length(j->'to')=1 AND j?&ARRAY['content','saker:report']
   AND j-ARRAY['@context','id','type','actor','object','to','content','saker:report']='{}'::jsonb
   AND jsonb_typeof(o)='array' AND jsonb_array_length(o)=1 AND jsonb_typeof(o->0)='string'
   AND(private.saker_federation_path(o->>0,'objects')OR private.saker_federation_path(o->>0,'comments'))
   AND private.saker_federation_text(j->'content',0,1000)
   AND jsonb_typeof(j->'saker:report')='object' AND(j->'saker:report')?&ARRAY['schema_version','reason'] AND(j->'saker:report')-ARRAY['schema_version','reason']='{}'::jsonb
   AND j#>'{saker:report,schema_version}'='1'::jsonb AND jsonb_typeof(j#>'{saker:report,reason}')='string'
   AND j#>>'{saker:report,reason}' IN('spam','harassment','hate','nudity','violence','self_harm','misinformation','impersonation','other'),false);
  v_target:=o->>0;
 END IF;
 IF NOT v_ok OR v_kind IS NULL OR v_target IS NULL THEN RAISE EXCEPTION 'Invalid federation content shape';END IF;
 RETURN jsonb_build_object('kind',v_kind,'target',v_target,'activity',j);
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Invalid federation content activity' USING ERRCODE='22023';
END $$;
CREATE FUNCTION private.saker_federation_enqueue(p_actor uuid,p_actor_uri text,p_body text,p_recipients text[])
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE v_hash text;v_id text;v_prior private.saker_federation_activities;v_count integer;BEGIN
 v_hash:=encode(extensions.digest(convert_to(p_body,'UTF8'),'sha256'),'hex');v_id:=p_body::jsonb->>'id';
 -- Frozen bytes: stored exactly once; retries re-sign this same body_text.
 INSERT INTO private.saker_federation_activities(actor_uri,activity_id,body_text,body_sha256)VALUES(p_actor_uri,v_id,p_body,v_hash)ON CONFLICT DO NOTHING;
 SELECT * INTO v_prior FROM private.saker_federation_activities WHERE actor_uri=p_actor_uri AND activity_id=v_id FOR UPDATE;
 IF v_prior.body_sha256 IS DISTINCT FROM v_hash OR v_prior.body_text IS DISTINCT FROM p_body THEN RAISE EXCEPTION 'Federation identity equivocation' USING ERRCODE='23505';END IF;
 IF EXISTS(SELECT 1 FROM private.saker_federation_outbox WHERE local_actor=p_actor AND activity_id=v_id)THEN RAISE EXCEPTION 'Federation activity already queued' USING ERRCODE='23505';END IF;
 INSERT INTO private.saker_federation_outbox(local_actor,actor_uri,activity_id,recipient_actor,body_text,body_sha256,policy_epoch,consent_epoch)
  SELECT p_actor,p_actor_uri,v_id,r.recipient,p_body,v_hash,s.epoch,c.epoch
  FROM(SELECT DISTINCT x AS recipient FROM unnest(p_recipients)AS x WHERE x IS NOT NULL)r
  CROSS JOIN private.saker_federation_settings s JOIN private.saker_federation_consent c ON c.actor_id=p_actor WHERE s.singleton;
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN v_count;
END $$;
-- Withdrawal-class content (Delete, Undo) survives actor/peer/consent
-- cancellation exactly like a relationship Undo; key rotation still cancels all.
CREATE OR REPLACE FUNCTION private.saker_federation_cancel_jobs(p_actor uuid DEFAULT NULL,p_follow text DEFAULT NULL,p_peer text DEFAULT NULL,p_event uuid DEFAULT gen_random_uuid(),p_all boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 -- Caller already holds the changed authority. Job-only mutations take no new
 -- authority locks, so claim (job-only) cannot invert the permit lock order.
 UPDATE private.saker_federation_jobs j SET cancel_requested=true,cancel_event=COALESCE(j.cancel_event,p_event),state=CASE WHEN j.state='queued' THEN 'cancelled_before_send' ELSE j.state END
 FROM private.saker_federation_outbox o WHERE(o.local_actor,o.activity_id,o.recipient_actor)=(j.local_actor,j.activity_id,j.recipient_actor)
 AND(p_actor IS NULL OR j.local_actor=p_actor)AND(p_peer IS NULL OR j.recipient_actor=p_peer)
 AND(p_follow IS NULL OR COALESCE(o.body_text::jsonb#>>'{object,id}',o.body_text::jsonb->>'id')=p_follow)
 AND(p_all OR o.body_text::jsonb->>'type' NOT IN('Undo','Delete'))AND j.state IN('queued','leased','uncertain_prior_delivery');
 UPDATE private.saker_federation_leases l SET cancel_requested=true,cancel_event=j.cancel_event FROM private.saker_federation_jobs j WHERE l.job_id=j.job_id AND j.cancel_requested AND l.terminal_outcome IS NULL;
 UPDATE private.saker_federation_permits p SET cancel_requested=true FROM private.saker_federation_leases l WHERE l.lease_id=p.lease_id AND l.cancel_requested AND p.terminal_outcome IS NULL;
END $$;
-- Relationship apply is unchanged except for inbound request/accept notices.
CREATE OR REPLACE FUNCTION private.saker_federation_apply(p_actor uuid,p_verified_actor text,p_body text,p_outbound boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE j jsonb;f jsonb;local_uri text;remote_uri text;hash text;prior private.saker_federation_activities;r private.saker_federation_relationships;ack jsonb;effect text:='none';next_state text;next_revision bigint;
BEGIN
 j:=private.saker_federation_validate(p_body);f:=CASE WHEN j->>'type'='Follow' THEN j ELSE j->'object' END;
 local_uri:=private.saker_federation_policy(p_actor,j->>'type'='Undo');
 IF(p_outbound AND j->>'actor'IS DISTINCT FROM local_uri)OR(NOT p_outbound AND j#>>'{to,0}'IS DISTINCT FROM local_uri)OR j->>'actor'IS DISTINCT FROM p_verified_actor THEN RAISE EXCEPTION 'Federation actor mismatch' USING ERRCODE='42501';END IF;
 remote_uri:=CASE WHEN p_outbound THEN j#>>'{to,0}' ELSE j->>'actor' END;
 IF remote_uri=local_uri THEN RAISE EXCEPTION 'Remote actor required' USING ERRCODE='22023';END IF;
 PERFORM 1 FROM private.saker_federation_peers WHERE actor_uri=remote_uri AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Peer unavailable' USING ERRCODE='42501';END IF;
 hash:=encode(extensions.digest(convert_to(p_body,'UTF8'),'sha256'),'hex');
 INSERT INTO private.saker_federation_activities(actor_uri,activity_id,body_text,body_sha256)VALUES(j->>'actor',j->>'id',p_body,hash)ON CONFLICT DO NOTHING;
 SELECT * INTO prior FROM private.saker_federation_activities WHERE actor_uri=j->>'actor' AND activity_id=j->>'id' FOR UPDATE;
 IF prior.body_sha256 IS DISTINCT FROM hash OR prior.body_text IS DISTINCT FROM p_body THEN RAISE EXCEPTION 'Federation identity equivocation' USING ERRCODE='23505';END IF;
 SELECT outcome INTO ack FROM private.saker_federation_receipts WHERE local_actor=p_actor AND actor_uri=j->>'actor' AND activity_id=j->>'id';
 IF FOUND THEN RETURN ack;END IF;
 SELECT * INTO r FROM private.saker_federation_relationships WHERE local_actor=p_actor AND follow_id=f->>'id' FOR UPDATE;
 IF FOUND AND r.original_follow IS DISTINCT FROM f THEN RAISE EXCEPTION 'Original Follow conflict' USING ERRCODE='23505';END IF;
 -- Intake exhaustion must not block an effective revocation of existing authority.
 IF(SELECT count(*)FROM private.saker_federation_receipts WHERE local_actor=p_actor)>=8192 AND NOT(j->>'type'='Undo' AND r.local_actor IS NOT NULL AND r.state IN('pending','accepted'))THEN RAISE EXCEPTION 'Federation quota exceeded' USING ERRCODE='54000';END IF;
 IF j->>'type'IN('Accept','Reject')AND r.local_actor IS NULL THEN RAISE EXCEPTION 'Unsolicited Follow decision' USING ERRCODE='23505';END IF;
 -- An Undo may precede its Follow, but may only create an inbound tombstone.
 IF p_outbound AND j->>'type'='Undo' AND r.local_actor IS NULL THEN RAISE EXCEPTION 'Unknown original Follow' USING ERRCODE='23505';END IF;
 next_state:=r.state;next_revision:=COALESCE(r.revision,0);
 IF j->>'type'='Follow' AND r.local_actor IS NULL THEN next_state:='pending';effect:='request';
 ELSIF j->>'type'='Undo' AND r.state IS DISTINCT FROM 'revoked' THEN next_state:='revoked';effect:='revoke';
 ELSIF j->>'type'IN('Accept','Reject')AND r.state='pending' THEN next_state:=CASE WHEN j->>'type'='Accept' THEN 'accepted' ELSE 'rejected' END;effect:=CASE WHEN j->>'type'='Accept' THEN 'accept' ELSE 'reject' END;
 END IF;
 IF effect<>'none' THEN
  next_revision:=next_revision+1;
  INSERT INTO private.saker_federation_relationships(local_actor,follow_id,original_follow,state,revision)VALUES(p_actor,f->>'id',f,next_state,next_revision)
  ON CONFLICT(local_actor,follow_id)DO UPDATE SET state=excluded.state,revision=excluded.revision;
 END IF;
 ack:=jsonb_build_object('federation_version',1,'actor_id',p_actor,'activity_id',j->>'id','body_sha256',hash,'follow_id',f->>'id','state',next_state,'revision',next_revision,'effect',effect);
 INSERT INTO private.saker_federation_receipts(local_actor,actor_uri,activity_id,outcome)VALUES(p_actor,j->>'actor',j->>'id',ack);
 IF p_outbound AND effect<>'none' THEN
  INSERT INTO private.saker_federation_outbox(local_actor,actor_uri,activity_id,recipient_actor,body_text,body_sha256,policy_epoch,consent_epoch)
   SELECT p_actor,j->>'actor',j->>'id',remote_uri,p_body,hash,s.epoch,c.epoch FROM private.saker_federation_settings s JOIN private.saker_federation_consent c ON c.actor_id=p_actor WHERE s.singleton;
 END IF;
 IF NOT p_outbound AND effect='request' THEN
  INSERT INTO private.saker_federation_notifications(recipient_actor,kind,remote_actor)VALUES(p_actor,'remote_follow_request',j->>'actor');
 ELSIF NOT p_outbound AND effect='accept' THEN
  INSERT INTO private.saker_federation_notifications(recipient_actor,kind,remote_actor)VALUES(p_actor,'remote_follow_accepted',j->>'actor');
 END IF;
 RETURN ack;
END $$;
CREATE FUNCTION private.saker_federation_apply_content(p_recipient uuid,p_verified_actor text,p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE v_check jsonb;j jsonb;o jsonb;m jsonb;v_projection jsonb;v_kind text;v_target text;v_sender text;v_local text;v_hash text;v_prior private.saker_federation_activities;v_ack jsonb;v_effect text:='none';
 v_object private.saker_federation_remote_objects;v_consent private.saker_federation_publication_consent;v_revision bigint;v_audience text;v_evidence text;v_attestation jsonb;v_interaction uuid;v_withdrawal boolean;v_flagged text;v_undone boolean;
BEGIN
 v_check:=private.saker_federation_validate_content(p_body);j:=v_check->'activity';v_kind:=v_check->>'kind';v_target:=v_check->>'target';v_sender:=j->>'actor';o:=j->'object';
 IF v_sender IS DISTINCT FROM p_verified_actor THEN RAISE EXCEPTION 'Federation actor mismatch' USING ERRCODE='42501';END IF;
 v_withdrawal:=v_kind IN('publish_delete','undo_like','delete_comment','actor_delete');
 v_local:=private.saker_federation_policy(p_recipient,v_withdrawal);
 IF v_kind IN('like','undo_like','comment','delete_comment','flag')AND j#>>'{to,0}' IS DISTINCT FROM v_local THEN RAISE EXCEPTION 'Federation recipient mismatch' USING ERRCODE='42501';END IF;
 -- Publications are only accepted from actors the recipient follows.
 IF v_kind IN('publish_create','publish_update')AND NOT private.saker_federation_follows(p_recipient,v_local,v_sender)THEN RAISE EXCEPTION 'Unsolicited federation publication' USING ERRCODE='42501';END IF;
 v_hash:=encode(extensions.digest(convert_to(p_body,'UTF8'),'sha256'),'hex');
 INSERT INTO private.saker_federation_activities(actor_uri,activity_id,body_text,body_sha256)VALUES(v_sender,j->>'id',p_body,v_hash)ON CONFLICT DO NOTHING;
 SELECT * INTO v_prior FROM private.saker_federation_activities WHERE actor_uri=v_sender AND activity_id=j->>'id' FOR UPDATE;
 IF v_prior.body_sha256 IS DISTINCT FROM v_hash OR v_prior.body_text IS DISTINCT FROM p_body THEN RAISE EXCEPTION 'Federation identity equivocation' USING ERRCODE='23505';END IF;
 SELECT outcome INTO v_ack FROM private.saker_federation_receipts WHERE local_actor=p_recipient AND actor_uri=v_sender AND activity_id=j->>'id';
 IF FOUND THEN RETURN v_ack;END IF;
 IF NOT v_withdrawal AND(SELECT count(*)FROM private.saker_federation_receipts WHERE local_actor=p_recipient)>=65536 THEN RAISE EXCEPTION 'Federation quota exceeded' USING ERRCODE='54000';END IF;
 IF v_kind IN('publish_create','publish_update')THEN
  m:=o->'saker:publication';v_projection:=m->'projection';v_revision:=(m->>'revision')::bigint;
  v_audience:=CASE WHEN j#>>'{to,0}'='https://www.w3.org/ns/activitystreams#Public' THEN 'public' ELSE 'followers' END;
  v_evidence:=v_projection->>'evidence_class';
  v_attestation:=CASE WHEN m->>'kind'='passport_result' AND jsonb_typeof(v_projection->'issuer_attestation')='object' THEN v_projection->'issuer_attestation' END;
  -- A claim of issuer_verified without an attestation is stored as self_claimed.
  IF v_evidence='issuer_verified' AND v_attestation IS NULL THEN v_evidence:='self_claimed';END IF;
  SELECT * INTO v_object FROM private.saker_federation_remote_objects WHERE object_uri=o->>'id' FOR UPDATE;
  IF FOUND THEN
   IF v_object.remote_actor IS DISTINCT FROM v_sender THEN RAISE EXCEPTION 'Remote object authority mismatch' USING ERRCODE='42501';END IF;
   IF v_object.kind IS DISTINCT FROM m->>'kind' THEN RAISE EXCEPTION 'Remote object kind conflict' USING ERRCODE='23505';END IF;
   IF v_object.tombstoned_at IS NOT NULL OR v_revision<v_object.revision THEN v_effect:='none';
   ELSIF v_revision=v_object.revision THEN
    IF v_object.body_text::jsonb->'object' IS DISTINCT FROM o THEN RAISE EXCEPTION 'Remote revision equivocation' USING ERRCODE='23505';END IF;
    v_effect:='none';
   ELSE
    UPDATE private.saker_federation_remote_objects SET body_text=p_body,body_sha256=v_hash,revision=v_revision,audience=v_audience,
     updated_at=COALESCE((o->>'updated')::timestamptz,clock_timestamp()),issuer_verified=false,evidence_class=v_evidence,issuer_attestation=v_attestation WHERE object_uri=o->>'id';
    v_effect:='updated';
   END IF;
  ELSE
   INSERT INTO private.saker_federation_remote_objects(object_uri,remote_actor,kind,audience,body_text,body_sha256,revision,published_at,updated_at,evidence_class,issuer_attestation)
   VALUES(o->>'id',v_sender,m->>'kind',v_audience,p_body,v_hash,v_revision,(o->>'published')::timestamptz,(o->>'updated')::timestamptz,v_evidence,v_attestation);
   v_effect:=CASE WHEN v_kind='publish_update' THEN 'updated' ELSE 'created' END;
  END IF;
  INSERT INTO private.saker_federation_remote_deliveries(local_actor,object_uri,activity_id)VALUES(p_recipient,o->>'id',j->>'id')ON CONFLICT DO NOTHING;
 ELSIF v_kind='publish_delete' THEN
  m:=o->'saker:publication';v_revision:=(m->>'revision')::bigint;
  SELECT * INTO v_object FROM private.saker_federation_remote_objects WHERE object_uri=o->>'id' FOR UPDATE;
  IF FOUND THEN
   IF v_object.remote_actor IS DISTINCT FROM v_sender THEN RAISE EXCEPTION 'Remote object authority mismatch' USING ERRCODE='42501';END IF;
   IF v_object.kind IS DISTINCT FROM m->>'kind' THEN RAISE EXCEPTION 'Remote object kind conflict' USING ERRCODE='23505';END IF;
   IF v_object.tombstoned_at IS NULL THEN
    IF v_revision<=v_object.revision THEN RAISE EXCEPTION 'Stale remote tombstone' USING ERRCODE='23505';END IF;
    -- Body is retained for audit; reads stop disclosing it.
    UPDATE private.saker_federation_remote_objects SET tombstoned_at=clock_timestamp(),issuer_verified=false WHERE object_uri=o->>'id';
    INSERT INTO private.saker_federation_notifications(recipient_actor,kind,object_uri,remote_actor)
     SELECT p_recipient,'remote_object_deleted',o->>'id',v_sender WHERE EXISTS(SELECT 1 FROM private.saker_federation_local_interactions l WHERE l.local_actor=p_recipient AND l.object_uri=o->>'id');
    v_effect:='deleted';
   END IF;
  ELSE
   -- Delete before Create leaves a terminal tombstone; no later Create revives it.
   INSERT INTO private.saker_federation_remote_objects(object_uri,remote_actor,kind,audience,body_text,body_sha256,revision,tombstoned_at)
   VALUES(o->>'id',v_sender,m->>'kind',CASE WHEN j#>>'{to,0}'='https://www.w3.org/ns/activitystreams#Public' THEN 'public' ELSE 'followers' END,p_body,v_hash,v_revision,clock_timestamp());
   v_effect:='deleted';
  END IF;
  INSERT INTO private.saker_federation_remote_deliveries(local_actor,object_uri,activity_id)VALUES(p_recipient,o->>'id',j->>'id')ON CONFLICT DO NOTHING;
 ELSIF v_kind='actor_delete' THEN
  UPDATE private.saker_federation_remote_objects SET tombstoned_at=clock_timestamp(),issuer_verified=false WHERE remote_actor=v_sender AND tombstoned_at IS NULL;
  UPDATE private.saker_federation_remote_interactions SET undone_at=clock_timestamp()WHERE remote_actor=v_sender AND undone_at IS NULL;
  UPDATE private.saker_federation_relationships SET state='revoked',revision=revision+1 WHERE local_actor=p_recipient AND state<>'revoked' AND(original_follow->>'actor'=v_sender OR original_follow->>'object'=v_sender);
  PERFORM private.saker_federation_cancel_jobs(p_recipient,NULL,v_sender);
  v_effect:='actor_deleted';
 ELSE
  -- Interactions target this recipient's own federated object (or a comment on it).
  v_flagged:=v_target;
  IF v_kind='flag' AND private.saker_federation_path(v_target,'comments')THEN
   SELECT i.object_uri INTO v_target FROM private.saker_federation_remote_interactions i WHERE i.kind='comment' AND i.comment_uri=v_flagged;
   IF NOT FOUND THEN RAISE EXCEPTION 'Local object unavailable' USING ERRCODE='P0002';END IF;
  END IF;
  SELECT * INTO v_consent FROM private.saker_federation_publication_consent WHERE object_uri=v_target AND actor_id=p_recipient FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Local object unavailable' USING ERRCODE='P0002';END IF;
  IF v_kind IN('like','comment','flag')AND(v_consent.state<>'published' OR(v_consent.audience<>'public' AND NOT private.saker_federation_follows(p_recipient,v_sender,v_local)))THEN RAISE EXCEPTION 'Local object not visible to sender' USING ERRCODE='42501';END IF;
  IF v_kind='like' THEN
   IF EXISTS(SELECT 1 FROM private.saker_federation_remote_interactions i WHERE i.kind='like' AND i.object_uri=v_target AND i.remote_actor=v_sender AND i.undone_at IS NULL)THEN v_effect:='none';
   ELSE
    v_undone:=EXISTS(SELECT 1 FROM private.saker_federation_remote_interactions i WHERE i.kind='undo_like' AND i.target_activity_id=j->>'id' AND i.remote_actor=v_sender);
    INSERT INTO private.saker_federation_remote_interactions(object_uri,remote_actor,kind,activity_id,undone_at)VALUES(v_target,v_sender,'like',j->>'id',CASE WHEN v_undone THEN clock_timestamp()END)RETURNING interaction_id INTO v_interaction;
    IF NOT v_undone THEN
     INSERT INTO private.saker_federation_notifications(recipient_actor,kind,object_uri,remote_actor,interaction_id)VALUES(p_recipient,'remote_like',v_target,v_sender,v_interaction);
     v_effect:='liked';
    END IF;
   END IF;
  ELSIF v_kind='undo_like' THEN
   UPDATE private.saker_federation_remote_interactions SET undone_at=clock_timestamp()WHERE kind='like' AND activity_id=o->>'id' AND remote_actor=v_sender AND undone_at IS NULL;
   v_effect:=CASE WHEN FOUND THEN 'unliked' ELSE 'none' END;
   INSERT INTO private.saker_federation_remote_interactions(object_uri,remote_actor,kind,activity_id,target_activity_id)VALUES(v_target,v_sender,'undo_like',j->>'id',o->>'id');
  ELSIF v_kind='comment' THEN
   IF EXISTS(SELECT 1 FROM private.saker_federation_remote_interactions i WHERE i.kind='comment' AND i.comment_uri=o->>'id')THEN RAISE EXCEPTION 'Remote comment identity conflict' USING ERRCODE='23505';END IF;
   v_undone:=EXISTS(SELECT 1 FROM private.saker_federation_remote_interactions i WHERE i.kind='delete_comment' AND i.comment_uri=o->>'id' AND i.remote_actor=v_sender);
   INSERT INTO private.saker_federation_remote_interactions(object_uri,remote_actor,kind,activity_id,comment_uri,content,undone_at)VALUES(v_target,v_sender,'comment',j->>'id',o->>'id',o->>'content',CASE WHEN v_undone THEN clock_timestamp()END)RETURNING interaction_id INTO v_interaction;
   IF NOT v_undone THEN
    INSERT INTO private.saker_federation_notifications(recipient_actor,kind,object_uri,remote_actor,interaction_id)VALUES(p_recipient,'remote_comment',v_target,v_sender,v_interaction);
    v_effect:='commented';
   END IF;
  ELSIF v_kind='delete_comment' THEN
   UPDATE private.saker_federation_remote_interactions SET undone_at=clock_timestamp()WHERE kind='comment' AND comment_uri=o->>'id' AND remote_actor=v_sender AND undone_at IS NULL;
   v_effect:=CASE WHEN FOUND THEN 'comment_deleted' ELSE 'none' END;
   INSERT INTO private.saker_federation_remote_interactions(object_uri,remote_actor,kind,activity_id,comment_uri)VALUES(v_target,v_sender,'delete_comment',j->>'id',o->>'id');
  ELSE
   INSERT INTO private.saker_federation_remote_interactions(object_uri,remote_actor,kind,activity_id,comment_uri,content,reason)
   VALUES(v_target,v_sender,'flag',j->>'id',CASE WHEN v_flagged<>v_target THEN v_flagged END,j->>'content',j#>>'{saker:report,reason}')RETURNING interaction_id INTO v_interaction;
   INSERT INTO private.saker_federation_remote_reports(recipient_actor,remote_actor,object_uri,reason,note,activity_id)VALUES(p_recipient,v_sender,v_flagged,j#>>'{saker:report,reason}',j->>'content',j->>'id');
   INSERT INTO private.saker_federation_notifications(recipient_actor,kind,object_uri,remote_actor,interaction_id)VALUES(p_recipient,'remote_flag',v_target,v_sender,v_interaction);
   v_effect:='flagged';
  END IF;
 END IF;
 -- Content receipts never claim that a remote erased anything.
 v_ack:=jsonb_build_object('federation_version',1,'actor_id',p_recipient,'activity_id',j->>'id','body_sha256',v_hash,'kind','content','effect',v_effect);
 INSERT INTO private.saker_federation_receipts(local_actor,actor_uri,activity_id,outcome)VALUES(p_recipient,v_sender,j->>'id',v_ack);
 RETURN v_ack;
END $$;

-- Inbound admission: unchanged peer/time/nonce custody, plus a 24h retired-key
-- window, recipient blocks/defederation refusal and the content branch.
CREATE OR REPLACE FUNCTION public.saker_federation_receive(p_recipient uuid,p_verified_actor text,p_key_id text,p_key_sha256 text,p_key_epoch bigint,p_nonce text,p_created bigint,p_expires bigint,p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE p private.saker_federation_peers;n private.saker_federation_nonces;j jsonb;hash text;ack jsonb;relationship boolean;BEGIN
 PERFORM private.saker_federation_executor();
 -- Serialize nonce budgets across recipients without sharing state with user commands.
 PERFORM pg_advisory_xact_lock(hashtextextended('saker_federation_nonce|'||COALESCE(p_verified_actor,''),0));
 -- Live peer/key epoch check precedes even a previously successful retry.
 SELECT * INTO p FROM private.saker_federation_peers WHERE actor_uri=p_verified_actor AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Peer key unavailable' USING ERRCODE='42501';END IF;
 IF p.key_id IS DISTINCT FROM p_key_id OR p.key_sha256 IS DISTINCT FROM p_key_sha256 OR p.key_epoch IS DISTINCT FROM p_key_epoch THEN
  PERFORM 1 FROM private.saker_federation_peer_key_history h WHERE h.actor_uri=p_verified_actor AND h.key_epoch=p_key_epoch AND h.key_id=p_key_id AND h.key_sha256=p_key_sha256 AND h.retired_at>clock_timestamp()-interval '24 hours';
  IF NOT FOUND THEN RAISE EXCEPTION 'Peer key unavailable' USING ERRCODE='42501';END IF;
 END IF;
 IF p_created IS NULL OR p_expires IS NULL OR p_created<0 OR p_expires<=p_created OR p_expires::numeric-p_created::numeric>300 OR extract(epoch FROM clock_timestamp())<p_created-60 OR extract(epoch FROM clock_timestamp())>p_expires+60 THEN RAISE EXCEPTION 'Invalid signature time' USING ERRCODE='42501';END IF;
 IF p_nonce IS NULL OR p_nonce!~'^[A-Za-z0-9_-]{16,128}$' THEN RAISE EXCEPTION 'Invalid transport nonce' USING ERRCODE='22023';END IF;
 IF private.saker_federation_refused(p_recipient,p_verified_actor)THEN RAISE EXCEPTION 'Federation sender refused' USING ERRCODE='42501';END IF;
 BEGIN j:=p_body::jsonb;EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Invalid federation activity' USING ERRCODE='22023';END;
 relationship:=jsonb_typeof(j)='object' AND jsonb_typeof(j->'@context')='string';
 IF relationship THEN j:=private.saker_federation_validate(p_body);ELSE j:=private.saker_federation_validate_content(p_body)->'activity';END IF;
 IF j->>'actor'IS DISTINCT FROM p_verified_actor THEN RAISE EXCEPTION 'Signer mismatch' USING ERRCODE='42501';END IF;
 -- At the nonce budget, only one effective relationship Undo per existing live
 -- relationship can add a receipt. Content and fresh retries cannot grow it.
 IF NOT EXISTS(SELECT 1 FROM private.saker_federation_nonces WHERE actor_uri=p_verified_actor AND key_id=p_key_id AND key_epoch=p_key_epoch AND nonce=p_nonce)AND(SELECT count(*)FROM private.saker_federation_nonces WHERE actor_uri=p_verified_actor)>=65536 THEN
  PERFORM private.saker_federation_policy(p_recipient,j->>'type'='Undo');
  IF NOT relationship OR j->>'type'<>'Undo' OR NOT EXISTS(SELECT 1 FROM private.saker_federation_relationships WHERE local_actor=p_recipient AND follow_id=j#>>'{object,id}' AND original_follow=j->'object' AND state IN('pending','accepted'))THEN RAISE EXCEPTION 'Transport nonce quota exceeded' USING ERRCODE='54000';END IF;
 END IF;
 hash:=encode(extensions.digest(convert_to(p_body,'UTF8'),'sha256'),'hex');
 -- Apply and nonce insert are one transaction; a nonce collision rolls back all
 -- effects. Fresh nonce retry still reuses the original recipient outcome.
 IF relationship THEN ack:=private.saker_federation_apply(p_recipient,p_verified_actor,p_body,false);
 ELSE ack:=private.saker_federation_apply_content(p_recipient,p_verified_actor,p_body);END IF;
 INSERT INTO private.saker_federation_nonces(actor_uri,key_id,key_epoch,nonce,signed_created,signed_expires,local_actor,activity_id,body_sha256)VALUES(p_verified_actor,p_key_id,p_key_epoch,p_nonce,p_created,p_expires,p_recipient,j->>'id',hash)ON CONFLICT DO NOTHING;
 SELECT * INTO n FROM private.saker_federation_nonces WHERE actor_uri=p_verified_actor AND key_id=p_key_id AND key_epoch=p_key_epoch AND nonce=p_nonce FOR UPDATE;
 IF n.signed_created IS DISTINCT FROM p_created OR n.signed_expires IS DISTINCT FROM p_expires OR n.local_actor IS DISTINCT FROM p_recipient OR n.activity_id IS DISTINCT FROM j->>'id' OR n.body_sha256 IS DISTINCT FROM hash THEN RAISE EXCEPTION 'Transport nonce conflict' USING ERRCODE='23505';END IF;
 RETURN ack;
END $$;

CREATE FUNCTION public.saker_federation_publish(p_owner uuid,p_session uuid,p_request uuid,p_post uuid,p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_settings private.saker_federation_settings;v_actor uuid;v_hash text;v_input jsonb;v_stored jsonb;v_local text;v_check jsonb;j jsonb;o jsonb;m jsonb;
 v_operation private.saker_publication_operations;v_review text;v_review_sha text;v_review_audience text;v_audience text;v_consent private.saker_federation_publication_consent;v_recipients text[];v_count integer;v_ack jsonb;
BEGIN
 SELECT * INTO v_settings FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_body IS NULL OR octet_length(p_body)NOT BETWEEN 1 AND 262144 THEN RAISE EXCEPTION 'Invalid federation publication' USING ERRCODE='22023';END IF;
 v_hash:=encode(extensions.digest(convert_to(p_body,'UTF8'),'sha256'),'hex');
 v_input:=jsonb_build_object('post_id',p_post,'body_sha256',v_hash);
 v_stored:=private.saker_federation_request_replay(v_actor,p_request,'publish',v_input);
 IF v_stored IS NOT NULL THEN RETURN v_stored;END IF;
 IF EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones WHERE local_actor=v_actor)THEN RAISE EXCEPTION 'Federation account erased' USING ERRCODE='42501';END IF;
 v_local:=private.saker_federation_policy(v_actor,false);
 v_check:=private.saker_federation_validate_content(p_body);j:=v_check->'activity';o:=j->'object';m:=o->'saker:publication';
 IF v_check->>'kind' NOT IN('publish_create','publish_update')OR j->>'id' IS DISTINCT FROM v_settings.canonical_origin||'/federation/activities/'||p_request::text
  OR o->>'id' IS DISTINCT FROM v_settings.canonical_origin||'/federation/objects/'||p_post::text OR m->>'instance_id' IS DISTINCT FROM v_settings.instance_id::text THEN RAISE EXCEPTION 'Publication activity identity mismatch' USING ERRCODE='22023';END IF;
 IF j->>'actor' IS DISTINCT FROM v_local THEN RAISE EXCEPTION 'Federation actor mismatch' USING ERRCODE='42501';END IF;
 SELECT * INTO v_operation FROM private.saker_publication_operations WHERE owner_id=p_owner AND post_id=p_post FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 SELECT c.review_json,c.review_sha256,c.audience INTO v_review,v_review_sha,v_review_audience FROM private.saker_publication_current(p_owner,v_operation.operation_id)c;
 IF NOT FOUND THEN RAISE EXCEPTION 'Publication not committed or withdrawn' USING ERRCODE='42501';END IF;
 IF v_review_audience NOT IN('public','followers')THEN RAISE EXCEPTION 'Private publication cannot federate' USING ERRCODE='42501';END IF;
 -- Only the exact committed review projection and caption may leave; the
 -- outbound audience may narrow a public review to followers but never widen
 -- a followers review, and the consent records the audience that actually left.
 v_audience:=CASE WHEN j#>>'{to,0}'='https://www.w3.org/ns/activitystreams#Public' THEN 'public' ELSE 'followers' END;
 IF v_review::jsonb->'projection' IS DISTINCT FROM m->'projection' OR v_review::jsonb->'caption' IS DISTINCT FROM o->'content'
  OR(v_audience='public' AND v_review_audience<>'public')THEN RAISE EXCEPTION 'Publication review mismatch' USING ERRCODE='22023';END IF;
 SELECT * INTO v_consent FROM private.saker_federation_publication_consent WHERE post_id=p_post FOR UPDATE;
 IF FOUND AND(v_consent.actor_id IS DISTINCT FROM v_actor OR v_consent.state<>'published')THEN RAISE EXCEPTION 'Federated publication withdrawn' USING ERRCODE='42501';END IF;
 IF(m->>'revision')::bigint IS DISTINCT FROM COALESCE(v_consent.revision,0)+1 OR(j->>'type'='Create')IS DISTINCT FROM(v_consent.post_id IS NULL)THEN RAISE EXCEPTION 'Publication revision conflict' USING ERRCODE='23505';END IF;
 -- No relay: Public and followers both go to accepted followers only.
 SELECT COALESCE(array_agg(DISTINCT r.original_follow->>'actor'),ARRAY[]::text[])INTO v_recipients
 FROM private.saker_federation_relationships r JOIN private.saker_federation_peers pe ON pe.actor_uri=r.original_follow->>'actor' AND pe.enabled
 WHERE r.local_actor=v_actor AND r.state='accepted' AND r.original_follow->>'object'=v_local AND NOT private.saker_federation_refused(v_actor,r.original_follow->>'actor');
 v_count:=private.saker_federation_enqueue(v_actor,v_local,p_body,v_recipients);
 INSERT INTO private.saker_federation_publication_consent(post_id,actor_id,request_id,operation_id,review_sha256,object_uri,kind,audience,revision,body_sha256,state)
 VALUES(p_post,v_actor,p_request,v_operation.operation_id,v_review_sha,o->>'id',m->>'kind',v_audience,(m->>'revision')::bigint,v_hash,'published')
 ON CONFLICT(post_id)DO UPDATE SET request_id=excluded.request_id,review_sha256=excluded.review_sha256,kind=excluded.kind,audience=excluded.audience,revision=excluded.revision,body_sha256=excluded.body_sha256,epoch=private.saker_federation_publication_consent.epoch+1;
 v_ack:=jsonb_build_object('federation_version',1,'request_id',p_request,'post_id',p_post,'object_uri',o->>'id','activity_id',j->>'id','body_sha256',v_hash,'revision',(m->>'revision')::bigint,'recipients',v_count,'state','published');
 RETURN private.saker_federation_request_record(v_actor,p_request,'publish',v_input,v_ack);
END $$;
CREATE FUNCTION public.saker_federation_withdraw(p_owner uuid,p_session uuid,p_request uuid,p_post uuid,p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_settings private.saker_federation_settings;v_actor uuid;v_hash text;v_input jsonb;v_stored jsonb;v_local text;v_check jsonb;j jsonb;o jsonb;m jsonb;
 v_consent private.saker_federation_publication_consent;v_recipients text[];v_count integer;v_ack jsonb;
BEGIN
 SELECT * INTO v_settings FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_body IS NULL OR octet_length(p_body)NOT BETWEEN 1 AND 262144 THEN RAISE EXCEPTION 'Invalid federation withdrawal' USING ERRCODE='22023';END IF;
 v_hash:=encode(extensions.digest(convert_to(p_body,'UTF8'),'sha256'),'hex');
 v_input:=jsonb_build_object('post_id',p_post,'body_sha256',v_hash);
 v_stored:=private.saker_federation_request_replay(v_actor,p_request,'withdraw',v_input);
 IF v_stored IS NOT NULL THEN RETURN v_stored;END IF;
 -- Withdrawal is always allowed, including after consent disable.
 v_local:=private.saker_federation_policy(v_actor,true);
 v_check:=private.saker_federation_validate_content(p_body);j:=v_check->'activity';o:=j->'object';m:=o->'saker:publication';
 IF v_check->>'kind' IS DISTINCT FROM 'publish_delete' OR j->>'id' IS DISTINCT FROM v_settings.canonical_origin||'/federation/activities/'||p_request::text
  OR o->>'id' IS DISTINCT FROM v_settings.canonical_origin||'/federation/objects/'||p_post::text OR m->>'instance_id' IS DISTINCT FROM v_settings.instance_id::text THEN RAISE EXCEPTION 'Withdrawal activity identity mismatch' USING ERRCODE='22023';END IF;
 IF j->>'actor' IS DISTINCT FROM v_local THEN RAISE EXCEPTION 'Federation actor mismatch' USING ERRCODE='42501';END IF;
 SELECT * INTO v_consent FROM private.saker_federation_publication_consent WHERE post_id=p_post AND actor_id=v_actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Publication was never federated' USING ERRCODE='P0002';END IF;
 IF v_consent.state='withdrawn' THEN RAISE EXCEPTION 'Federated publication already withdrawn' USING ERRCODE='23505';END IF;
 IF m->>'kind' IS DISTINCT FROM v_consent.kind OR(j#>>'{to,0}'='https://www.w3.org/ns/activitystreams#Public')IS DISTINCT FROM(v_consent.audience='public')THEN RAISE EXCEPTION 'Withdrawal shape mismatch' USING ERRCODE='22023';END IF;
 IF(m->>'revision')::bigint IS DISTINCT FROM v_consent.revision+1 THEN RAISE EXCEPTION 'Withdrawal revision conflict' USING ERRCODE='23505';END IF;
 -- Queued Create/Update bytes for this object are cancelled before the Delete
 -- is queued; Delete jobs are withdrawal-class and are not cancelled here.
 PERFORM private.saker_federation_cancel_jobs(v_actor,v_consent.object_uri);
 SELECT COALESCE(array_agg(DISTINCT ob.recipient_actor),ARRAY[]::text[])INTO v_recipients
 FROM private.saker_federation_outbox ob JOIN private.saker_federation_peers pe ON pe.actor_uri=ob.recipient_actor AND pe.enabled
 WHERE ob.local_actor=v_actor AND ob.body_text::jsonb#>>'{object,id}'=v_consent.object_uri AND NOT private.saker_federation_refused(v_actor,ob.recipient_actor);
 v_count:=private.saker_federation_enqueue(v_actor,v_local,p_body,v_recipients);
 UPDATE private.saker_federation_publication_consent SET state='withdrawn',withdrawn_at=clock_timestamp(),request_id=p_request,revision=(m->>'revision')::bigint,body_sha256=v_hash,epoch=epoch+1 WHERE post_id=p_post;
 v_ack:=jsonb_build_object('federation_version',1,'request_id',p_request,'post_id',p_post,'object_uri',o->>'id','activity_id',j->>'id','body_sha256',v_hash,'revision',(m->>'revision')::bigint,'recipients',v_count,'state','withdrawn');
 RETURN private.saker_federation_request_record(v_actor,p_request,'withdraw',v_input,v_ack);
END $$;
CREATE FUNCTION public.saker_federation_interact(p_owner uuid,p_session uuid,p_request uuid,p_body text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_settings private.saker_federation_settings;v_actor uuid;v_hash text;v_input jsonb;v_stored jsonb;v_local text;v_check jsonb;j jsonb;o jsonb;v_kind text;v_target text;
 v_object private.saker_federation_remote_objects;v_prior private.saker_federation_local_interactions;v_comment text;v_ack jsonb;v_withdrawal boolean;
BEGIN
 SELECT * INTO v_settings FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 IF p_body IS NULL OR octet_length(p_body)NOT BETWEEN 1 AND 16384 THEN RAISE EXCEPTION 'Invalid federation interaction' USING ERRCODE='22023';END IF;
 v_hash:=encode(extensions.digest(convert_to(p_body,'UTF8'),'sha256'),'hex');
 v_input:=jsonb_build_object('body_sha256',v_hash);
 v_stored:=private.saker_federation_request_replay(v_actor,p_request,'interact',v_input);
 IF v_stored IS NOT NULL THEN RETURN v_stored;END IF;
 v_check:=private.saker_federation_validate_content(p_body);j:=v_check->'activity';o:=j->'object';v_kind:=v_check->>'kind';v_target:=v_check->>'target';
 IF v_kind NOT IN('like','undo_like','comment','delete_comment','flag')OR j->>'id' IS DISTINCT FROM v_settings.canonical_origin||'/federation/activities/'||p_request::text THEN RAISE EXCEPTION 'Interaction activity identity mismatch' USING ERRCODE='22023';END IF;
 v_withdrawal:=v_kind IN('undo_like','delete_comment');
 IF NOT v_withdrawal AND EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones WHERE local_actor=v_actor)THEN RAISE EXCEPTION 'Federation account erased' USING ERRCODE='42501';END IF;
 v_local:=private.saker_federation_policy(v_actor,v_withdrawal);
 IF j->>'actor' IS DISTINCT FROM v_local THEN RAISE EXCEPTION 'Federation actor mismatch' USING ERRCODE='42501';END IF;
 SELECT * INTO v_object FROM private.saker_federation_remote_objects WHERE object_uri=v_target FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Remote object unavailable' USING ERRCODE='P0002';END IF;
 IF j#>>'{to,0}' IS DISTINCT FROM v_object.remote_actor THEN RAISE EXCEPTION 'Interaction recipient mismatch' USING ERRCODE='22023';END IF;
 IF NOT private.saker_federation_visible(v_actor,v_target)THEN RAISE EXCEPTION 'Remote object not visible' USING ERRCODE='42501';END IF;
 PERFORM 1 FROM private.saker_federation_peers WHERE actor_uri=v_object.remote_actor AND enabled FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Peer unavailable' USING ERRCODE='42501';END IF;
 IF NOT v_withdrawal AND v_object.tombstoned_at IS NOT NULL THEN RAISE EXCEPTION 'Remote object withdrawn' USING ERRCODE='42501';END IF;
 IF v_kind='like' AND EXISTS(SELECT 1 FROM private.saker_federation_local_interactions l WHERE l.local_actor=v_actor AND l.object_uri=v_target AND l.kind='like' AND l.undone_at IS NULL)THEN RAISE EXCEPTION 'Remote object already liked' USING ERRCODE='23505';END IF;
 IF v_kind='undo_like' THEN
  SELECT * INTO v_prior FROM private.saker_federation_local_interactions l WHERE l.local_actor=v_actor AND l.kind='like' AND l.activity_id=o->>'id' FOR UPDATE;
  IF NOT FOUND OR v_prior.object_uri IS DISTINCT FROM v_target OR v_prior.body_text::jsonb IS DISTINCT FROM o OR v_prior.undone_at IS NOT NULL THEN RAISE EXCEPTION 'Unknown original Like' USING ERRCODE='23505';END IF;
  UPDATE private.saker_federation_local_interactions SET undone_at=clock_timestamp()WHERE local_actor=v_actor AND request_id=v_prior.request_id;
 ELSIF v_kind='delete_comment' THEN
  SELECT * INTO v_prior FROM private.saker_federation_local_interactions l WHERE l.local_actor=v_actor AND l.kind='comment' AND l.comment_uri=o->>'id' FOR UPDATE;
  IF NOT FOUND OR v_prior.object_uri IS DISTINCT FROM v_target OR v_prior.undone_at IS NOT NULL THEN RAISE EXCEPTION 'Unknown original comment' USING ERRCODE='23505';END IF;
  UPDATE private.saker_federation_local_interactions SET undone_at=clock_timestamp()WHERE local_actor=v_actor AND request_id=v_prior.request_id;
  v_comment:=o->>'id';
 ELSIF v_kind='comment' THEN
  -- The comment Note id is derived from the request id, like the activity id.
  IF o->>'id' IS DISTINCT FROM v_settings.canonical_origin||'/federation/comments/'||p_request::text THEN RAISE EXCEPTION 'Comment identity mismatch' USING ERRCODE='22023';END IF;
  IF EXISTS(SELECT 1 FROM private.saker_federation_local_interactions l WHERE l.kind='comment' AND l.comment_uri=o->>'id')THEN RAISE EXCEPTION 'Comment identity conflict' USING ERRCODE='23505';END IF;
  v_comment:=o->>'id';
 END IF;
 PERFORM private.saker_federation_enqueue(v_actor,v_local,p_body,ARRAY[v_object.remote_actor]);
 v_ack:=jsonb_build_object('federation_version',1,'request_id',p_request,'kind',v_kind,'object_uri',v_target,'activity_id',j->>'id','body_sha256',v_hash,'state','queued');
 IF v_kind IN('comment','delete_comment')THEN v_ack:=v_ack||jsonb_build_object('comment_uri',v_comment);END IF;
 INSERT INTO private.saker_federation_local_interactions(local_actor,request_id,kind,object_uri,activity_id,comment_uri,body_text,outcome)VALUES(v_actor,p_request,v_kind,v_target,j->>'id',v_comment,p_body,v_ack);
 RETURN private.saker_federation_request_record(v_actor,p_request,'interact',v_input,v_ack);
END $$;
CREATE FUNCTION public.saker_federation_block(p_owner uuid,p_session uuid,p_request uuid,p_actor text,p_blocked boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_actor uuid;v_input jsonb;v_stored jsonb;v_ack jsonb;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 IF p_blocked IS NULL OR NOT private.saker_federation_path(p_actor,'actors')OR p_actor IS NOT DISTINCT FROM private.saker_federation_home(v_actor)THEN RAISE EXCEPTION 'Invalid federation block' USING ERRCODE='22023';END IF;
 v_input:=jsonb_build_object('actor',p_actor,'blocked',p_blocked);
 v_stored:=private.saker_federation_request_replay(v_actor,p_request,'block',v_input);
 IF v_stored IS NOT NULL THEN RETURN v_stored;END IF;
 IF p_blocked THEN
  INSERT INTO private.saker_federation_blocks(local_actor,blocked_actor,request_id)VALUES(v_actor,p_actor,p_request)ON CONFLICT DO NOTHING;
  PERFORM private.saker_federation_cancel_jobs(v_actor,NULL,p_actor);
  UPDATE private.saker_federation_relationships SET state='revoked',revision=revision+1 WHERE local_actor=v_actor AND state<>'revoked' AND(original_follow->>'actor'=p_actor OR original_follow->>'object'=p_actor);
  DELETE FROM private.saker_federation_notifications WHERE recipient_actor=v_actor AND remote_actor=p_actor;
 ELSE
  DELETE FROM private.saker_federation_blocks WHERE local_actor=v_actor AND blocked_actor=p_actor;
 END IF;
 v_ack:=jsonb_build_object('federation_version',1,'request_id',p_request,'actor',p_actor,'blocked',p_blocked);
 RETURN private.saker_federation_request_record(v_actor,p_request,'block',v_input,v_ack);
END $$;
CREATE FUNCTION public.saker_federation_rotate_key(p_owner uuid,p_session uuid,p_request uuid,p_key_id text,p_key_sha256 text,p_public_key_pem text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_actor uuid;v_input jsonb;v_stored jsonb;v_key private.saker_federation_local_keys;v_ack jsonb;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 IF p_key_id IS NULL OR octet_length(p_key_id)NOT BETWEEN 1 AND 2048 OR p_key_id~'[[:space:][:cntrl:]]' OR p_key_sha256 IS NULL OR p_key_sha256!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid federation key' USING ERRCODE='22023';END IF;
 IF private.saker_federation_key_digest(p_public_key_pem)IS DISTINCT FROM p_key_sha256 THEN RAISE EXCEPTION 'Federation key digest mismatch' USING ERRCODE='22023';END IF;
 v_input:=jsonb_build_object('key_id',p_key_id,'key_sha256',p_key_sha256);
 v_stored:=private.saker_federation_request_replay(v_actor,p_request,'rotate_key',v_input);
 IF v_stored IS NOT NULL THEN RETURN v_stored;END IF;
 SELECT * INTO v_key FROM private.saker_federation_local_keys WHERE actor_id=v_actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Local signing key unavailable' USING ERRCODE='P0002';END IF;
 -- key_id may stay stable (actor#main-key); key material may never be reused.
 IF v_key.key_sha256=p_key_sha256 OR EXISTS(SELECT 1 FROM private.saker_federation_local_key_history h WHERE h.actor_id=v_actor AND h.key_sha256=p_key_sha256)THEN RAISE EXCEPTION 'Federation key reuse' USING ERRCODE='22023';END IF;
 INSERT INTO private.saker_federation_local_key_history(actor_id,key_epoch,key_id,key_sha256,public_key_pem,retired_at)VALUES(v_actor,v_key.key_epoch,v_key.key_id,v_key.key_sha256,v_key.public_key_pem,clock_timestamp());
 -- The existing local-key trigger cancels every queued job for this actor.
 UPDATE private.saker_federation_local_keys SET key_id=p_key_id,key_sha256=p_key_sha256,public_key_pem=p_public_key_pem,key_epoch=v_key.key_epoch+1 WHERE actor_id=v_actor;
 v_ack:=jsonb_build_object('federation_version',1,'request_id',p_request,'actor_id',v_actor,'key_id',p_key_id,'key_sha256',p_key_sha256,'key_epoch',v_key.key_epoch+1);
 RETURN private.saker_federation_request_record(v_actor,p_request,'rotate_key',v_input,v_ack);
END $$;
CREATE FUNCTION public.saker_federation_erase(p_owner uuid,p_session uuid,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_settings private.saker_federation_settings;v_actor uuid;v_input jsonb:='{}'::jsonb;v_stored jsonb;v_local text;v_consent private.saker_federation_consent;v_publication private.saker_federation_publication_consent;
 v_body text;v_now text;v_audience text;v_recipients text[];v_tombstones integer:=0;v_count integer:=0;v_activity text;v_context jsonb;v_ack jsonb;
BEGIN
 SELECT * INTO v_settings FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 v_stored:=private.saker_federation_request_replay(v_actor,p_request,'erase',v_input);
 IF v_stored IS NOT NULL THEN RETURN v_stored;END IF;
 IF EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones WHERE local_actor=v_actor)THEN RAISE EXCEPTION 'Federation account already erased' USING ERRCODE='23505';END IF;
 v_local:=private.saker_federation_home(v_actor);
 v_now:=to_char(clock_timestamp()AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"');
 v_context:=private.saker_federation_content_context();
 -- Disclosure stops first: cancel queued non-withdrawal bytes, then disable consent.
 PERFORM private.saker_federation_cancel_jobs(v_actor);
 SELECT * INTO v_consent FROM private.saker_federation_consent WHERE actor_id=v_actor FOR UPDATE;
 IF FOUND AND v_consent.enabled THEN UPDATE private.saker_federation_consent SET enabled=false,epoch=epoch+1 WHERE actor_id=v_actor;END IF;
 UPDATE private.saker_publication_actors SET federation_enabled=false WHERE actor_id=v_actor AND federation_enabled;
 IF v_consent.actor_id IS NOT NULL AND v_settings.canonical_origin IS NOT NULL AND v_settings.instance_id IS NOT NULL THEN
  FOR v_publication IN SELECT * FROM private.saker_federation_publication_consent WHERE actor_id=v_actor AND state='published' ORDER BY post_id FOR UPDATE LOOP
   v_audience:=CASE WHEN v_publication.audience='public' THEN 'https://www.w3.org/ns/activitystreams#Public' ELSE v_local||'/followers' END;
   v_body:=jsonb_build_object('@context',v_context,'id',v_settings.canonical_origin||'/federation/activities/'||gen_random_uuid()::text,'type','Delete','actor',v_local,'to',jsonb_build_array(v_audience),
    'object',jsonb_build_object('id',v_publication.object_uri,'type','Tombstone','formerType','Note','attributedTo',v_local,'to',jsonb_build_array(v_audience),'deleted',v_now,
     'saker:publication',jsonb_build_object('schema_version',1,'kind',v_publication.kind,'revision',v_publication.revision+1,'instance_id',v_settings.instance_id)))::text;
   PERFORM private.saker_federation_validate_content(v_body);
   SELECT COALESCE(array_agg(DISTINCT ob.recipient_actor),ARRAY[]::text[])INTO v_recipients
   FROM private.saker_federation_outbox ob JOIN private.saker_federation_peers pe ON pe.actor_uri=ob.recipient_actor AND pe.enabled
   WHERE ob.local_actor=v_actor AND ob.body_text::jsonb#>>'{object,id}'=v_publication.object_uri AND NOT private.saker_federation_refused(v_actor,ob.recipient_actor);
   PERFORM private.saker_federation_enqueue(v_actor,v_local,v_body,v_recipients);
   UPDATE private.saker_federation_publication_consent SET state='withdrawn',withdrawn_at=clock_timestamp(),revision=v_publication.revision+1,body_sha256=encode(extensions.digest(convert_to(v_body,'UTF8'),'sha256'),'hex'),epoch=epoch+1 WHERE post_id=v_publication.post_id;
   v_tombstones:=v_tombstones+1;
  END LOOP;
  v_activity:=v_settings.canonical_origin||'/federation/activities/'||p_request::text;
  v_body:=jsonb_build_object('@context',v_context,'id',v_activity,'type','Delete','actor',v_local,'object',v_local,'to',jsonb_build_array('https://www.w3.org/ns/activitystreams#Public'))::text;
  PERFORM private.saker_federation_validate_content(v_body);
  SELECT COALESCE(array_agg(DISTINCT x.peer),ARRAY[]::text[])INTO v_recipients FROM(
   SELECT r.original_follow->>'actor' AS peer FROM private.saker_federation_relationships r WHERE r.local_actor=v_actor
   UNION SELECT r.original_follow->>'object' FROM private.saker_federation_relationships r WHERE r.local_actor=v_actor
   UNION SELECT ob.recipient_actor FROM private.saker_federation_outbox ob WHERE ob.local_actor=v_actor)x
  JOIN private.saker_federation_peers pe ON pe.actor_uri=x.peer AND pe.enabled WHERE x.peer<>v_local AND NOT private.saker_federation_refused(v_actor,x.peer);
  v_count:=private.saker_federation_enqueue(v_actor,v_local,v_body,v_recipients);
 END IF;
 UPDATE private.saker_federation_relationships SET state='revoked',revision=revision+1 WHERE local_actor=v_actor AND state<>'revoked';
 INSERT INTO private.saker_federation_account_tombstones(local_actor,request_id,activity_id)VALUES(v_actor,p_request,v_activity);
 v_ack:=jsonb_build_object('federation_version',1,'request_id',p_request,'actor_id',v_actor,'activity_id',v_activity,'tombstones',v_tombstones,'recipients',v_count);
 RETURN private.saker_federation_request_record(v_actor,p_request,'erase',v_input,v_ack);
END $$;
-- Delivery state of an erasure. The erase only enqueues the tombstones; the
-- account (and the signing authority its actor key is) must survive until every
-- tombstone job is terminal, which the owner reads here before deleting it.
CREATE FUNCTION public.saker_federation_erase_status(p_owner uuid,p_session uuid,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_actor uuid;v_pending bigint;v_delivered bigint;v_failed bigint;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 IF NOT EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones WHERE local_actor=v_actor AND request_id=p_request)THEN RAISE EXCEPTION 'Federation erasure unavailable' USING ERRCODE='P0002';END IF;
 -- The erase cancelled every other queued byte first, so the jobs still queued
 -- or leased for this actor are exactly its undelivered tombstones.
 SELECT count(*)FILTER(WHERE jb.state IN('queued','leased')),count(*)FILTER(WHERE jb.state='delivered'),count(*)FILTER(WHERE jb.state IN('failed_before_send','cancelled_before_send','uncertain_prior_delivery'))
 INTO v_pending,v_delivered,v_failed FROM private.saker_federation_jobs jb WHERE jb.local_actor=v_actor;
 RETURN jsonb_build_object('federation_version',1,'request_id',p_request,'actor_id',v_actor,'state',CASE WHEN v_pending=0 THEN 'complete' ELSE 'pending' END,'pending',v_pending,'delivered',v_delivered,'failed',v_failed);
END $$;

-- Policy is unchanged except that an erased account can never disclose again
-- (discovery, publish, interact, collections and non-withdrawal permits).
CREATE OR REPLACE FUNCTION private.saker_federation_policy(p_actor uuid,p_withdrawal boolean DEFAULT false)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE s private.saker_federation_settings;c private.saker_federation_consent;a private.saker_publication_actors;BEGIN
 SELECT * INTO s FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 SELECT * INTO a FROM private.saker_publication_actors WHERE actor_id=p_actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Actor unavailable' USING ERRCODE='P0002';END IF;
 -- Remote activity cannot target a deleted, banned or anonymous local account.
 PERFORM 1 FROM auth.users WHERE id=a.owner_id AND NOT is_anonymous AND deleted_at IS NULL AND(banned_until IS NULL OR banned_until<=now())FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Actor unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO c FROM private.saker_federation_consent WHERE actor_id=p_actor FOR SHARE;
 IF s.canonical_origin IS NULL OR s.instance_id IS NULL OR c.actor_id IS NULL THEN RAISE EXCEPTION 'Federation unavailable' USING ERRCODE='42501';END IF;
 IF NOT p_withdrawal THEN
  IF NOT s.enabled OR NOT c.enabled OR NOT a.federation_enabled THEN RAISE EXCEPTION 'Federation disabled' USING ERRCODE='42501';END IF;
  IF EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones t WHERE t.local_actor=p_actor)THEN RAISE EXCEPTION 'Federation account erased' USING ERRCODE='42501';END IF;
  PERFORM 1 FROM private.saker_actor_card_heads h JOIN private.saker_actor_card_operations o ON(o.owner_id=h.owner_id AND o.operation_id=h.operation_id)
   WHERE h.owner_id=a.owner_id AND h.state='published' AND h.revision=c.card_revision AND o.state='published' AND o.revision=h.revision FOR SHARE OF h,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Actor consent stale' USING ERRCODE='42501';END IF;
 END IF;
 RETURN s.canonical_origin||'/federation/actors/'||p_actor::text;
END $$;
CREATE OR REPLACE FUNCTION public.saker_federation_dispatch_permit(p_worker uuid,p_job uuid,p_lease uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE j private.saker_federation_jobs;l private.saker_federation_leases;p private.saker_federation_permits;o private.saker_federation_outbox;s private.saker_federation_settings;c private.saker_federation_consent;k private.saker_federation_local_keys;peer private.saker_federation_peers;r private.saker_federation_relationships;body jsonb;f jsonb;withdrawal boolean;v_check jsonb;v_kind text;v_publication private.saker_federation_publication_consent;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();j:=private.saker_federation_dispatch_job_lock(p_job);
 SELECT * INTO l FROM private.saker_federation_leases WHERE lease_id=p_lease AND job_id=p_job AND worker_id=p_worker FOR UPDATE;
 IF NOT FOUND OR j.current_lease IS DISTINCT FROM p_lease THEN RAISE EXCEPTION 'Lease identity mismatch' USING ERRCODE='42501';END IF;
 SELECT * INTO p FROM private.saker_federation_permits WHERE lease_id=p_lease;
 IF FOUND THEN RETURN private.saker_federation_permit_view(p);END IF;
 IF j.state<>'leased' OR j.cancel_requested OR l.cancel_requested OR l.terminal_outcome IS NOT NULL OR l.expires_at<=clock_timestamp()THEN RAISE EXCEPTION 'Lease unavailable' USING ERRCODE='42501';END IF;
 SELECT * INTO o FROM private.saker_federation_outbox WHERE(local_actor,activity_id,recipient_actor)=(j.local_actor,j.activity_id,j.recipient_actor);
 IF jsonb_typeof(o.body_text::jsonb->'@context')='string' THEN
  body:=private.saker_federation_validate(o.body_text);f:=CASE WHEN body->>'type'='Follow' THEN body ELSE body->'object' END;withdrawal:=body->>'type'='Undo';
  PERFORM private.saker_federation_policy(j.local_actor,withdrawal);
  SELECT * INTO s FROM private.saker_federation_settings WHERE singleton;
  SELECT * INTO c FROM private.saker_federation_consent WHERE actor_id=j.local_actor;
  SELECT * INTO k FROM private.saker_federation_local_keys WHERE actor_id=j.local_actor;
  SELECT * INTO peer FROM private.saker_federation_peers WHERE actor_uri=j.recipient_actor;
  SELECT * INTO r FROM private.saker_federation_relationships WHERE local_actor=j.local_actor AND follow_id=f->>'id';
  IF k.actor_id IS NULL OR peer.actor_uri IS NULL OR r.local_actor IS NULL OR NOT COALESCE(k.enabled,false)OR k.key_id IS DISTINCT FROM j.local_key_id OR k.key_epoch IS DISTINCT FROM j.local_key_epoch OR k.key_sha256 IS DISTINCT FROM j.local_key_sha256 OR peer.key_epoch IS DISTINCT FROM j.peer_key_epoch OR peer.key_sha256 IS DISTINCT FROM j.peer_key_sha256 OR peer.inbox_uri IS NULL OR peer.inbox_uri IS DISTINCT FROM j.inbox_uri OR NOT private.saker_federation_uri(peer.inbox_uri)OR substring(peer.inbox_uri FROM '^(https?://[^/]+)')IS DISTINCT FROM substring(peer.actor_uri FROM '^(https?://[^/]+)')OR r.original_follow IS DISTINCT FROM f OR o.body_sha256 IS DISTINCT FROM encode(extensions.digest(convert_to(o.body_text,'UTF8'),'sha256'),'hex')THEN RAISE EXCEPTION 'Dispatch authority changed' USING ERRCODE='42501';END IF;
  IF withdrawal THEN
   IF r.state<>'revoked' OR f->>'actor'IS DISTINCT FROM j.actor_uri OR f->>'object'IS DISTINCT FROM j.recipient_actor THEN RAISE EXCEPTION 'Withdrawal authority missing' USING ERRCODE='42501';END IF;
  ELSE
   IF NOT peer.enabled OR private.saker_federation_refused(j.local_actor,j.recipient_actor)OR s.epoch IS DISTINCT FROM o.policy_epoch OR c.epoch IS DISTINCT FROM o.consent_epoch OR(body->>'type'='Follow'AND r.state NOT IN('pending','accepted'))OR(body->>'type'='Accept'AND r.state<>'accepted')OR(body->>'type'='Reject'AND r.state<>'rejected')THEN RAISE EXCEPTION 'Disclosure authority revoked' USING ERRCODE='42501';END IF;
  END IF;
  INSERT INTO private.saker_federation_permits(job_id,lease_id,worker_id,body_sha256,policy_epoch,consent_epoch,relationship_revision,key_epoch,peer_key_epoch,issued_at,expires_at)VALUES(p_job,p_lease,p_worker,o.body_sha256,s.epoch,c.epoch,r.revision,k.key_epoch,peer.key_epoch,clock_timestamp(),least(l.expires_at,clock_timestamp()+interval '30 seconds'))RETURNING * INTO p;
 ELSE
  v_check:=private.saker_federation_validate_content(o.body_text);body:=v_check->'activity';v_kind:=v_check->>'kind';
  withdrawal:=v_kind IN('publish_delete','undo_like','delete_comment','actor_delete');
  PERFORM private.saker_federation_policy(j.local_actor,withdrawal);
  SELECT * INTO s FROM private.saker_federation_settings WHERE singleton;
  SELECT * INTO c FROM private.saker_federation_consent WHERE actor_id=j.local_actor;
  SELECT * INTO k FROM private.saker_federation_local_keys WHERE actor_id=j.local_actor;
  SELECT * INTO peer FROM private.saker_federation_peers WHERE actor_uri=j.recipient_actor;
  IF k.actor_id IS NULL OR peer.actor_uri IS NULL OR NOT COALESCE(k.enabled,false)OR k.key_id IS DISTINCT FROM j.local_key_id OR k.key_epoch IS DISTINCT FROM j.local_key_epoch OR k.key_sha256 IS DISTINCT FROM j.local_key_sha256 OR peer.key_epoch IS DISTINCT FROM j.peer_key_epoch OR peer.key_sha256 IS DISTINCT FROM j.peer_key_sha256 OR peer.inbox_uri IS NULL OR peer.inbox_uri IS DISTINCT FROM j.inbox_uri OR NOT private.saker_federation_uri(peer.inbox_uri)OR substring(peer.inbox_uri FROM '^(https?://[^/]+)')IS DISTINCT FROM substring(peer.actor_uri FROM '^(https?://[^/]+)')OR body->>'actor' IS DISTINCT FROM j.actor_uri OR o.body_sha256 IS DISTINCT FROM encode(extensions.digest(convert_to(o.body_text,'UTF8'),'sha256'),'hex')THEN RAISE EXCEPTION 'Dispatch authority changed' USING ERRCODE='42501';END IF;
  -- Blocks, defederation and disabled peers refuse every content permit.
  IF NOT peer.enabled OR private.saker_federation_refused(j.local_actor,j.recipient_actor)THEN RAISE EXCEPTION 'Disclosure authority revoked' USING ERRCODE='42501';END IF;
  IF NOT withdrawal THEN
   IF s.epoch IS DISTINCT FROM o.policy_epoch OR c.epoch IS DISTINCT FROM o.consent_epoch THEN RAISE EXCEPTION 'Disclosure authority revoked' USING ERRCODE='42501';END IF;
   IF v_kind IN('publish_create','publish_update')THEN
    SELECT * INTO v_publication FROM private.saker_federation_publication_consent WHERE object_uri=body#>>'{object,id}' AND actor_id=j.local_actor FOR SHARE;
    IF v_publication.state IS DISTINCT FROM 'published' OR(v_publication.audience IS DISTINCT FROM 'public' AND NOT private.saker_federation_follows(j.local_actor,j.recipient_actor,j.actor_uri))THEN RAISE EXCEPTION 'Publication authority revoked' USING ERRCODE='42501';END IF;
   END IF;
  END IF;
  INSERT INTO private.saker_federation_permits(job_id,lease_id,worker_id,body_sha256,policy_epoch,consent_epoch,relationship_revision,key_epoch,peer_key_epoch,issued_at,expires_at)VALUES(p_job,p_lease,p_worker,o.body_sha256,s.epoch,c.epoch,0,k.key_epoch,peer.key_epoch,clock_timestamp(),least(l.expires_at,clock_timestamp()+interval '30 seconds'))RETURNING * INTO p;
 END IF;
 RETURN private.saker_federation_permit_view(p);
END $$;
-- Receipts are stored unchanged in leases.peer_receipt for either shape.
CREATE OR REPLACE FUNCTION public.saker_federation_dispatch_finish(p_worker uuid,p_job uuid,p_lease uuid,p_permit uuid,p_outcome text,p_peer_receipt jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE j private.saker_federation_jobs;l private.saker_federation_leases;p private.saker_federation_permits;o private.saker_federation_outbox;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();j:=private.saker_federation_dispatch_job_lock(p_job);
 SELECT * INTO l FROM private.saker_federation_leases WHERE lease_id=p_lease AND job_id=p_job AND worker_id=p_worker FOR UPDATE;
 IF NOT FOUND OR j.current_lease IS DISTINCT FROM p_lease THEN RAISE EXCEPTION 'Lease identity mismatch' USING ERRCODE='42501';END IF;
 IF p_outcome IS NULL OR p_outcome NOT IN('delivered','cancelled_before_send','failed_before_send','uncertain_prior_delivery')THEN RAISE EXCEPTION 'Invalid finish outcome' USING ERRCODE='22023';END IF;
 SELECT * INTO p FROM private.saker_federation_permits WHERE lease_id=p_lease FOR UPDATE;
 IF p.permit_id IS DISTINCT FROM p_permit OR(p.permit_id IS NULL AND p_outcome IN('delivered','uncertain_prior_delivery'))THEN RAISE EXCEPTION 'Permit identity mismatch' USING ERRCODE='42501';END IF;
 SELECT * INTO o FROM private.saker_federation_outbox WHERE(local_actor,activity_id,recipient_actor)=(j.local_actor,j.activity_id,j.recipient_actor);
 IF p_outcome='delivered' AND jsonb_typeof(o.body_text::jsonb->'@context')='string' THEN
  IF jsonb_typeof(p_peer_receipt)IS DISTINCT FROM 'object'OR NOT p_peer_receipt?&ARRAY['federation_version','actor_id','activity_id','body_sha256','follow_id','state','revision','effect']OR p_peer_receipt-ARRAY['federation_version','actor_id','activity_id','body_sha256','follow_id','state','revision','effect']<>'{}'::jsonb OR p_peer_receipt->'federation_version'IS DISTINCT FROM '1'::jsonb OR p_peer_receipt->>'activity_id'IS DISTINCT FROM j.activity_id OR p_peer_receipt->>'body_sha256'IS DISTINCT FROM o.body_sha256 OR p_peer_receipt->>'actor_id'IS DISTINCT FROM substring(j.recipient_actor FROM '/([^/]+)$')OR p_peer_receipt->>'follow_id'IS DISTINCT FROM COALESCE(o.body_text::jsonb#>>'{object,id}',o.body_text::jsonb->>'id')OR p_peer_receipt->>'state'NOT IN('pending','accepted','rejected','revoked')OR jsonb_typeof(p_peer_receipt->'state')IS DISTINCT FROM 'string'OR p_peer_receipt->>'effect'NOT IN('request','accept','reject','revoke','none')OR jsonb_typeof(p_peer_receipt->'effect')IS DISTINCT FROM 'string'OR NOT private.saker_publication_number(p_peer_receipt->'revision',1000000)OR(p_peer_receipt->>'revision')::numeric<1 THEN RAISE EXCEPTION 'Peer receipt mismatch' USING ERRCODE='22023';END IF;
 ELSIF p_outcome='delivered' THEN
  IF NOT COALESCE(jsonb_typeof(p_peer_receipt)='object' AND p_peer_receipt?&ARRAY['federation_version','actor_id','activity_id','body_sha256','kind','effect']
   AND p_peer_receipt-ARRAY['federation_version','actor_id','activity_id','body_sha256','kind','effect']='{}'::jsonb AND p_peer_receipt->'federation_version'='1'::jsonb
   AND p_peer_receipt->'kind'='"content"'::jsonb AND p_peer_receipt->>'activity_id'=j.activity_id AND p_peer_receipt->>'body_sha256'=o.body_sha256
   AND jsonb_typeof(p_peer_receipt->'actor_id')='string' AND p_peer_receipt->>'actor_id'=substring(j.recipient_actor FROM '/([^/]+)$')
   AND jsonb_typeof(p_peer_receipt->'effect')='string' AND p_peer_receipt->>'effect' IN('created','updated','deleted','liked','unliked','commented','comment_deleted','flagged','actor_deleted','none'),false)THEN RAISE EXCEPTION 'Peer receipt mismatch' USING ERRCODE='22023';END IF;
 ELSIF p_peer_receipt IS NOT NULL THEN RAISE EXCEPTION 'Unexpected peer receipt' USING ERRCODE='22023';END IF;
 IF l.terminal_outcome IS NOT NULL THEN
  IF l.terminal_outcome IS DISTINCT FROM p_outcome OR l.peer_receipt IS DISTINCT FROM p_peer_receipt THEN RAISE EXCEPTION 'Finish outcome conflict' USING ERRCODE='23505';END IF;
 ELSE
  UPDATE private.saker_federation_leases SET terminal_outcome=p_outcome,peer_receipt=p_peer_receipt,finished_at=clock_timestamp()WHERE lease_id=p_lease;
  UPDATE private.saker_federation_permits SET terminal_outcome=p_outcome WHERE lease_id=p_lease;
  UPDATE private.saker_federation_jobs SET state=p_outcome WHERE job_id=p_job;
 END IF;
 RETURN jsonb_build_object('worker_id',p_worker,'job_id',p_job,'lease_id',p_lease,'permit_id',p_permit,'outcome',p_outcome,'cancel_requested',l.cancel_requested);
END $$;
CREATE OR REPLACE FUNCTION public.saker_federation_resolve_command(p_owner uuid,p_session uuid,p_kind text,p_request uuid,p_command text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;origin text;home text;j jsonb;original json;op private.saker_federation_consent_operations;receipt jsonb;expected bigint;revision integer;activity private.saker_federation_activities;
BEGIN
 SELECT canonical_origin INTO origin FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 actor:=private.saker_federation_authorize(p_owner,p_session);
 IF p_kind IS NULL OR p_kind NOT IN('enable','disable','Follow','Accept','Reject','Undo','publish','withdraw','interact','block','rotate_key','erase','mark_notifications')OR p_request IS NULL OR p_request::text!~'^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'OR p_command IS NULL OR octet_length(p_command)NOT BETWEEN 1 AND (CASE WHEN p_kind IN('publish','withdraw','interact')THEN 262144 ELSE 16384 END) THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END IF;
 BEGIN
  original:=p_command::json;
  IF NOT private.saker_publication_unique_json(original)THEN RAISE EXCEPTION 'Duplicate fields';END IF;
  j:=original::jsonb;
 EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END;
 home:=origin||'/federation/actors/'||actor::text;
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
 ELSIF p_kind IN('publish','withdraw','interact','block','rotate_key','erase','mark_notifications')THEN
  -- The command is either the client request object carrying request_id, or
  -- (for content kinds) the exact activity bytes whose id derives from it.
  IF NOT COALESCE(jsonb_typeof(j)='object' AND((jsonb_typeof(j->'request_id')='string' AND j->>'request_id'=p_request::text)
   OR(p_kind IN('publish','withdraw','interact')AND j->>'id'=origin||'/federation/activities/'||p_request::text AND j->>'actor'=home)),false)THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END IF;
  SELECT q.outcome INTO receipt FROM private.saker_federation_requests q WHERE q.principal=actor AND q.request_id=p_request AND q.kind=p_kind;
 ELSE
  j:=private.saker_federation_validate(p_command);
  IF j->>'type'IS DISTINCT FROM p_kind OR j->>'actor'IS DISTINCT FROM home OR j->>'id'IS DISTINCT FROM origin||'/federation/activities/'||p_request::text THEN RAISE EXCEPTION 'Invalid federation resolution' USING ERRCODE='22023';END IF;
  SELECT * INTO activity FROM private.saker_federation_activities WHERE actor_uri=home AND activity_id=j->>'id';
  IF FOUND AND activity.body_text=p_command AND activity.body_sha256=encode(extensions.digest(convert_to(p_command,'UTF8'),'sha256'),'hex')THEN
   SELECT outcome INTO receipt FROM private.saker_federation_receipts WHERE local_actor=actor AND actor_uri=home AND activity_id=j->>'id';
  END IF;
 END IF;
 RETURN jsonb_build_object('federation_command_resolution_version',1,'kind',p_kind,'request_id',p_request,'state',CASE WHEN receipt IS NULL THEN 'unresolved'ELSE 'applied'END,'receipt',receipt);
END $$;

-- Owner reads. Remote objects are visible only when delivered to this owner or
-- authored by an actor this owner follows; blocked/defederated authors hide.
CREATE FUNCTION public.saker_federation_feed(p_owner uuid,p_session uuid,p_limit integer DEFAULT 20,p_before text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_actor uuid;v_row record;v_items jsonb:='[]'::jsonb;v_seen integer:=0;v_more boolean:=false;v_cursor text;v_micros bigint;v_key text;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 PERFORM private.saker_federation_cursor(p_limit,p_before);
 IF p_before IS NOT NULL THEN v_micros:=split_part(p_before,'|',1)::bigint;v_key:=substr(p_before,strpos(p_before,'|')+1);END IF;
 FOR v_row IN SELECT ro.object_uri,private.saker_federation_micros(ro.received_at)AS micros FROM private.saker_federation_remote_objects ro
  WHERE ro.tombstoned_at IS NULL AND private.saker_federation_visible(v_actor,ro.object_uri)
  AND(p_before IS NULL OR private.saker_federation_micros(ro.received_at)<v_micros OR(private.saker_federation_micros(ro.received_at)=v_micros AND ro.object_uri COLLATE "C"<v_key COLLATE "C"))
  ORDER BY ro.received_at DESC,ro.object_uri COLLATE "C" DESC LIMIT p_limit+1 LOOP
  v_seen:=v_seen+1;IF v_seen>p_limit THEN v_more:=true;EXIT;END IF;
  v_items:=v_items||jsonb_build_array(private.saker_federation_item(v_actor,v_row.object_uri));v_cursor:=v_row.micros::text||'|'||v_row.object_uri;
 END LOOP;
 RETURN jsonb_build_object('federation_version',1,'actor_id',v_actor,'items',v_items,'next_before',CASE WHEN v_more THEN v_cursor END);
END $$;
CREATE FUNCTION public.saker_federation_object(p_owner uuid,p_session uuid,p_object_uri text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_actor uuid;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 IF NOT COALESCE(private.saker_federation_uri(p_object_uri),false)THEN RAISE EXCEPTION 'Invalid federation object' USING ERRCODE='22023';END IF;
 IF NOT private.saker_federation_visible(v_actor,p_object_uri)THEN RAISE EXCEPTION 'Federation object unavailable' USING ERRCODE='P0002';END IF;
 RETURN jsonb_build_object('federation_version',1)||private.saker_federation_item(v_actor,p_object_uri)||jsonb_build_object(
  'interactions',COALESCE((SELECT jsonb_agg(jsonb_build_object('interaction_id',i.interaction_id,'kind',i.kind,'remote_actor',i.remote_actor,'comment_uri',i.comment_uri,'content',i.content,'created_at',private.saker_federation_time(i.created_at),'undone_at',private.saker_federation_time(i.undone_at))ORDER BY i.created_at,i.interaction_id)
   FROM private.saker_federation_remote_interactions i WHERE i.object_uri=p_object_uri AND i.kind<>'flag' AND NOT private.saker_federation_refused(v_actor,i.remote_actor)),'[]'::jsonb),
  'mine',COALESCE((SELECT jsonb_agg(l.outcome ORDER BY l.created_at,l.request_id)FROM private.saker_federation_local_interactions l WHERE l.local_actor=v_actor AND l.object_uri=p_object_uri),'[]'::jsonb));
END $$;
CREATE FUNCTION public.saker_federation_notifications(p_owner uuid,p_session uuid,p_limit integer DEFAULT 20,p_before text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_actor uuid;v_row record;v_items jsonb:='[]'::jsonb;v_seen integer:=0;v_more boolean:=false;v_cursor text;v_micros bigint;v_key text;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 PERFORM private.saker_federation_cursor(p_limit,p_before);
 IF p_before IS NOT NULL THEN v_micros:=split_part(p_before,'|',1)::bigint;v_key:=substr(p_before,strpos(p_before,'|')+1);END IF;
 FOR v_row IN SELECT nt.*,private.saker_federation_micros(nt.created_at)AS micros FROM private.saker_federation_notifications nt WHERE nt.recipient_actor=v_actor
  AND(p_before IS NULL OR private.saker_federation_micros(nt.created_at)<v_micros OR(private.saker_federation_micros(nt.created_at)=v_micros AND nt.notification_id::text COLLATE "C"<v_key COLLATE "C"))
  ORDER BY nt.created_at DESC,nt.notification_id::text COLLATE "C" DESC LIMIT p_limit+1 LOOP
  v_seen:=v_seen+1;IF v_seen>p_limit THEN v_more:=true;EXIT;END IF;
  v_items:=v_items||jsonb_build_array(jsonb_build_object('notification_id',v_row.notification_id,'kind',v_row.kind,'object_uri',v_row.object_uri,'remote_actor',v_row.remote_actor,'interaction_id',v_row.interaction_id,'created_at',private.saker_federation_time(v_row.created_at),'read_at',private.saker_federation_time(v_row.read_at)));
  v_cursor:=v_row.micros::text||'|'||v_row.notification_id::text;
 END LOOP;
 RETURN jsonb_build_object('federation_version',1,'actor_id',v_actor,'items',v_items,'next_before',CASE WHEN v_more THEN v_cursor END);
END $$;
CREATE FUNCTION public.saker_federation_mark_notifications(p_owner uuid,p_session uuid,p_request uuid,p_before text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_actor uuid;v_input jsonb;v_stored jsonb;v_micros bigint;v_key text;v_count integer;v_ack jsonb;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 PERFORM private.saker_federation_cursor(1,p_before);
 v_input:=jsonb_build_object('before',p_before);
 v_stored:=private.saker_federation_request_replay(v_actor,p_request,'mark_notifications',v_input);
 IF v_stored IS NOT NULL THEN RETURN v_stored;END IF;
 IF p_before IS NOT NULL THEN v_micros:=split_part(p_before,'|',1)::bigint;v_key:=substr(p_before,strpos(p_before,'|')+1);END IF;
 -- Marks every unread notice at or before the cursor (all when NULL).
 UPDATE private.saker_federation_notifications nt SET read_at=clock_timestamp()WHERE nt.recipient_actor=v_actor AND nt.read_at IS NULL
  AND(p_before IS NULL OR private.saker_federation_micros(nt.created_at)<v_micros OR(private.saker_federation_micros(nt.created_at)=v_micros AND nt.notification_id::text COLLATE "C"<=v_key COLLATE "C"));
 GET DIAGNOSTICS v_count=ROW_COUNT;
 v_ack:=jsonb_build_object('federation_version',1,'request_id',p_request,'marked',v_count);
 RETURN private.saker_federation_request_record(v_actor,p_request,'mark_notifications',v_input,v_ack);
END $$;
CREATE FUNCTION public.saker_federation_publication_status(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_actor uuid;v_consent private.saker_federation_publication_consent;v_delivered bigint;v_pending bigint;v_failed bigint;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 SELECT * INTO v_consent FROM private.saker_federation_publication_consent WHERE post_id=p_post AND actor_id=v_actor;
 IF NOT FOUND THEN RAISE EXCEPTION 'Federated publication unavailable' USING ERRCODE='P0002';END IF;
 SELECT count(*)FILTER(WHERE jb.state='delivered'),count(*)FILTER(WHERE jb.state IN('queued','leased','uncertain_prior_delivery')),count(*)FILTER(WHERE jb.state IN('failed_before_send','cancelled_before_send'))
 INTO v_delivered,v_pending,v_failed FROM private.saker_federation_jobs jb JOIN private.saker_federation_outbox ob ON(ob.local_actor,ob.activity_id,ob.recipient_actor)=(jb.local_actor,jb.activity_id,jb.recipient_actor)
 WHERE ob.local_actor=v_actor AND ob.body_sha256=v_consent.body_sha256;
 RETURN jsonb_build_object('federation_version',1,'post_id',v_consent.post_id,'object_uri',v_consent.object_uri,'kind',v_consent.kind,'audience',v_consent.audience,'revision',v_consent.revision,'state',v_consent.state,'body_sha256',v_consent.body_sha256,'delivered',v_delivered,'pending',v_pending,'failed',v_failed);
END $$;
CREATE FUNCTION public.saker_federation_blocks(p_owner uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_actor uuid;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 RETURN jsonb_build_object('federation_version',1,'blocked',COALESCE((SELECT jsonb_agg(b.blocked_actor ORDER BY b.blocked_actor COLLATE "C")FROM private.saker_federation_blocks b WHERE b.local_actor=v_actor),'[]'::jsonb));
END $$;
-- Unauthenticated public collection reads (served through the executor only).
CREATE FUNCTION public.saker_federation_collection(p_actor uuid,p_kind text,p_limit integer DEFAULT 20,p_before text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_settings private.saker_federation_settings;v_uri text;v_row record;v_items jsonb:='[]'::jsonb;v_seen integer:=0;v_more boolean:=false;v_cursor text;BEGIN
 PERFORM private.saker_federation_executor();
 SELECT * INTO v_settings FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 IF p_actor IS NULL OR p_kind IS NULL OR p_kind NOT IN('followers','following','outbox')THEN RAISE EXCEPTION 'Invalid federation collection' USING ERRCODE='22023';END IF;
 PERFORM private.saker_federation_owner_read_window(p_limit,p_before);
 BEGIN v_uri:=private.saker_federation_policy(p_actor,false);EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE 'P0002' THEN RETURN NULL;END;
 IF p_kind='outbox' THEN
  FOR v_row IN SELECT pc.object_uri AS item_key,a.body_text::jsonb AS item FROM private.saker_federation_publication_consent pc
   JOIN private.saker_federation_activities a ON a.actor_uri=v_uri AND a.activity_id=v_settings.canonical_origin||'/federation/activities/'||pc.request_id::text
   WHERE pc.actor_id=p_actor AND pc.state='published' AND pc.audience='public' AND(p_before IS NULL OR pc.object_uri COLLATE "C"<p_before COLLATE "C")
   ORDER BY pc.object_uri COLLATE "C" DESC LIMIT p_limit+1 LOOP
   v_seen:=v_seen+1;IF v_seen>p_limit THEN v_more:=true;EXIT;END IF;
   v_items:=v_items||jsonb_build_array(v_row.item);v_cursor:=v_row.item_key;
  END LOOP;
 ELSE
  FOR v_row IN SELECT x.item_key FROM(SELECT DISTINCT CASE WHEN p_kind='followers' THEN r.original_follow->>'actor' ELSE r.original_follow->>'object' END AS item_key
   FROM private.saker_federation_relationships r WHERE r.local_actor=p_actor AND r.state='accepted'
   AND((p_kind='followers' AND r.original_follow->>'object'=v_uri)OR(p_kind='following' AND r.original_follow->>'actor'=v_uri)))x
   WHERE p_before IS NULL OR x.item_key COLLATE "C"<p_before COLLATE "C"
   ORDER BY x.item_key COLLATE "C" DESC LIMIT p_limit+1 LOOP
   v_seen:=v_seen+1;IF v_seen>p_limit THEN v_more:=true;EXIT;END IF;
   v_items:=v_items||jsonb_build_array(v_row.item_key);v_cursor:=v_row.item_key;
  END LOOP;
 END IF;
 RETURN jsonb_build_object('federation_version',1,'kind',p_kind,'actor_uri',v_uri,'items',v_items,'next_before',CASE WHEN v_more THEN v_cursor END);
END $$;
CREATE FUNCTION public.saker_federation_public_object(p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_settings private.saker_federation_settings;v_consent private.saker_federation_publication_consent;v_uri text;v_body text;BEGIN
 PERFORM private.saker_federation_executor();
 SELECT * INTO v_settings FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 SELECT * INTO v_consent FROM private.saker_federation_publication_consent WHERE post_id=p_post AND state='published' AND audience='public';
 IF NOT FOUND THEN RETURN NULL;END IF;
 BEGIN v_uri:=private.saker_federation_policy(v_consent.actor_id,false);EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE 'P0002' THEN RETURN NULL;END;
 SELECT a.body_text INTO v_body FROM private.saker_federation_activities a WHERE a.actor_uri=v_uri AND a.activity_id=v_settings.canonical_origin||'/federation/activities/'||v_consent.request_id::text;
 IF NOT FOUND THEN RETURN NULL;END IF;
 -- Exact frozen bytes of the latest Public Create/Update; NULL once withdrawn.
 RETURN jsonb_build_object('federation_version',1,'post_id',v_consent.post_id,'object_uri',v_consent.object_uri,'body_text',v_body);
END $$;
-- Owner read of the committed reviewed source the API builds a publication from.
-- Uses the current committed head (edits applied); NULL when withdrawn/hidden.
CREATE FUNCTION public.saker_federation_publication_source(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_operation uuid;v_review text;v_sha text;v_at timestamptz;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 PERFORM private.saker_federation_authorize(p_owner,p_session);
 IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023';END IF;
 SELECT o.operation_id INTO v_operation FROM private.saker_publication_operations o WHERE o.owner_id=p_owner AND o.post_id=p_post AND o.state='published';
 IF NOT FOUND THEN RETURN NULL;END IF;
 SELECT c.review_json,c.review_sha256,c.updated_at INTO v_review,v_sha,v_at FROM private.saker_publication_current(p_owner,v_operation)c;
 IF NOT FOUND THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('federation_version',1,'post_id',p_post,'review_json',v_review,'review_sha256',v_sha,'published_at',private.saker_federation_time(v_at));
END $$;
-- Discovery and peer reads add up to three retired keys (newest first).
CREATE FUNCTION private.saker_federation_previous_keys(p_local uuid,p_peer text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('key_id',k.key_id,'public_key_pem',k.public_key_pem,'key_sha256',k.key_sha256,'key_epoch',k.key_epoch,'retired_at',private.saker_federation_time(k.retired_at))ORDER BY k.key_epoch DESC),'[]'::jsonb)
 FROM(SELECT h.key_id,h.public_key_pem,h.key_sha256,h.key_epoch,h.retired_at FROM private.saker_federation_local_key_history h WHERE p_local IS NOT NULL AND h.actor_id=p_local
  UNION ALL SELECT h.key_id,h.public_key_pem,h.key_sha256,h.key_epoch,h.retired_at FROM private.saker_federation_peer_key_history h WHERE p_peer IS NOT NULL AND h.actor_uri=p_peer
  ORDER BY key_epoch DESC LIMIT 3)k
$$;
CREATE OR REPLACE FUNCTION public.saker_federation_discovery(p_actor uuid DEFAULT NULL,p_handle text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE actor uuid;uri text;s private.saker_federation_settings;k private.saker_federation_local_keys;review text;avatar jsonb;BEGIN
 PERFORM private.saker_federation_executor();
 IF(p_actor IS NULL)=(p_handle IS NULL)OR(p_handle IS NOT NULL AND p_handle!~'^[a-z0-9][a-z0-9_]{1,29}$')THEN RAISE EXCEPTION 'Invalid discovery target' USING ERRCODE='22023';END IF;
 SELECT * INTO s FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 IF NOT s.enabled OR s.canonical_origin IS NULL OR s.instance_id IS NULL THEN RETURN NULL;END IF;
 SELECT a.actor_id INTO actor FROM private.saker_publication_actors a JOIN private.saker_actor_card_heads h USING(owner_id) JOIN private.saker_actor_card_operations o ON(o.owner_id=h.owner_id AND o.operation_id=h.operation_id)
 WHERE h.state='published' AND o.state='published' AND o.revision=h.revision AND((p_actor IS NOT NULL AND a.actor_id=p_actor)OR(p_handle IS NOT NULL AND o.review_json::jsonb->>'handle'=p_handle));
 IF NOT FOUND THEN RETURN NULL;END IF;
 BEGIN uri:=private.saker_federation_policy(actor,false);EXCEPTION WHEN SQLSTATE '42501' OR SQLSTATE 'P0002' THEN RETURN NULL;END;
 SELECT * INTO k FROM private.saker_federation_local_keys WHERE actor_id=actor AND enabled FOR SHARE;
 IF NOT FOUND THEN RETURN NULL;END IF;
 SELECT o.review_json INTO review FROM private.saker_publication_actors a JOIN private.saker_actor_card_heads h USING(owner_id) JOIN private.saker_actor_card_operations o ON(o.owner_id=h.owner_id AND o.operation_id=h.operation_id)WHERE a.actor_id=actor;
 SELECT jsonb_build_object('revision',h.revision,'asset_id',m.asset_id,'sha256',m.sha256)INTO avatar FROM private.saker_publication_actors a JOIN private.saker_actor_card_heads h USING(owner_id) JOIN private.saker_actor_card_assets m ON(m.owner_id=h.owner_id AND m.operation_id=h.operation_id)WHERE a.actor_id=actor AND m.image_bytes IS NOT NULL AND review::jsonb->'avatar'<>'null'::jsonb;
 IF review::jsonb->'avatar'<>'null'::jsonb AND avatar IS NULL THEN RETURN NULL;END IF;
 RETURN jsonb_build_object('published_avatar',avatar,'federation_version',1,'actor_id',actor,'actor_uri',uri,'instance_id',s.instance_id,'canonical_origin',s.canonical_origin,'review_json',review,'key_id',k.key_id,'key_sha256',k.key_sha256,'public_key_pem',k.public_key_pem,'key_epoch',k.key_epoch,'previous_keys',private.saker_federation_previous_keys(actor,NULL));
END $$;
CREATE OR REPLACE FUNCTION public.saker_federation_peer(p_actor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE p private.saker_federation_peers;BEGIN
 PERFORM private.saker_federation_executor();
 SELECT * INTO p FROM private.saker_federation_peers WHERE actor_uri=p_actor AND enabled;
 IF NOT FOUND THEN RAISE EXCEPTION 'Peer unavailable' USING ERRCODE='P0002';END IF;
 RETURN jsonb_build_object('federation_version',1,'actor_uri',p.actor_uri,'key_id',p.key_id,'key_sha256',p.key_sha256,'public_key_pem',p.public_key_pem,'key_epoch',p.key_epoch,'previous_keys',private.saker_federation_previous_keys(NULL,p.actor_uri));
END $$;

-- Operator moderation (capability federation_moderate, executor role only).
-- Operator idempotency keys never store a raw auth account id in federation
-- storage: the principal is a one-way derivation of the operator identity.
CREATE FUNCTION private.saker_federation_operator_principal(p_operator uuid)
RETURNS uuid LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$SELECT md5('saker_federation_operator|'||p_operator::text)::uuid$$;
CREATE FUNCTION public.saker_federation_defederate(p_operator uuid,p_session uuid,p_request uuid,p_origin text,p_enabled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_settings private.saker_federation_settings;v_input jsonb;v_stored jsonb;v_ack jsonb;BEGIN
 SELECT * INTO v_settings FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 PERFORM private.saker_federation_operator(p_operator,p_session);
 IF p_enabled IS NULL OR p_origin IS NULL OR p_origin!~'^(https://[a-z0-9][a-z0-9.-]*[a-z0-9](:[1-9][0-9]{0,4})?|http://127[.]0[.]0[.]1:5[7-9][0-9]{3})$' OR p_origin IS NOT DISTINCT FROM v_settings.canonical_origin THEN RAISE EXCEPTION 'Invalid federation origin' USING ERRCODE='22023';END IF;
 v_input:=jsonb_build_object('origin',p_origin,'enabled',p_enabled);
 v_stored:=private.saker_federation_request_replay(private.saker_federation_operator_principal(p_operator),p_request,'defederate',v_input);
 IF v_stored IS NOT NULL THEN RETURN v_stored;END IF;
 IF p_enabled THEN
  INSERT INTO private.saker_federation_defederated_origins(origin,request_id)VALUES(p_origin,p_request)ON CONFLICT DO NOTHING;
  -- Disabling peers fires the existing cancel trigger for every queued job.
  UPDATE private.saker_federation_peers SET enabled=false WHERE enabled AND private.saker_federation_origin(actor_uri)=p_origin;
  UPDATE private.saker_federation_relationships SET state='revoked',revision=revision+1 WHERE state<>'revoked' AND(private.saker_federation_origin(original_follow->>'actor')=p_origin OR private.saker_federation_origin(original_follow->>'object')=p_origin);
 ELSE
  -- Re-federation never re-enables peers; custody admission remains explicit.
  DELETE FROM private.saker_federation_defederated_origins WHERE origin=p_origin;
 END IF;
 v_ack:=jsonb_build_object('federation_version',1,'request_id',p_request,'origin',p_origin,'defederated',p_enabled);
 RETURN private.saker_federation_request_record(private.saker_federation_operator_principal(p_operator),p_request,'defederate',v_input,v_ack);
END $$;
CREATE FUNCTION public.saker_federation_trust_issuer(p_operator uuid,p_session uuid,p_request uuid,p_issuer_uri text,p_key_id text,p_public_key_pem text,p_enabled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_sha text;v_input jsonb;v_stored jsonb;v_prior private.saker_federation_issuers;v_had boolean;v_ack jsonb;BEGIN
 PERFORM private.saker_federation_operator(p_operator,p_session);
 IF p_enabled IS NULL OR NOT COALESCE(private.saker_federation_uri(p_issuer_uri)AND left(p_key_id,char_length(p_issuer_uri)+5)=p_issuer_uri||'#key-' AND substr(p_key_id,char_length(p_issuer_uri)+6)~'^[1-9][0-9]{0,8}$',false)THEN RAISE EXCEPTION 'Invalid federation issuer' USING ERRCODE='22023';END IF;
 v_sha:=private.saker_federation_key_digest(p_public_key_pem);
 v_input:=jsonb_build_object('issuer_uri',p_issuer_uri,'key_id',p_key_id,'key_sha256',v_sha,'enabled',p_enabled);
 v_stored:=private.saker_federation_request_replay(private.saker_federation_operator_principal(p_operator),p_request,'trust_issuer',v_input);
 IF v_stored IS NOT NULL THEN RETURN v_stored;END IF;
 SELECT * INTO v_prior FROM private.saker_federation_issuers WHERE issuer_uri=p_issuer_uri FOR UPDATE;
 v_had:=FOUND;
 INSERT INTO private.saker_federation_issuers(issuer_uri,key_id,public_key_pem,key_sha256,enabled,request_id)VALUES(p_issuer_uri,p_key_id,p_public_key_pem,v_sha,p_enabled,p_request)
 ON CONFLICT(issuer_uri)DO UPDATE SET key_id=excluded.key_id,public_key_pem=excluded.public_key_pem,key_sha256=excluded.key_sha256,enabled=excluded.enabled,request_id=excluded.request_id;
 -- Disabling or replacing a pinned key withdraws every verification it backed.
 IF v_had AND(NOT p_enabled OR v_prior.key_id IS DISTINCT FROM p_key_id OR v_prior.key_sha256 IS DISTINCT FROM v_sha)THEN
  UPDATE private.saker_federation_remote_objects SET issuer_verified=false WHERE issuer_verified AND issuer_attestation->>'key_id'=v_prior.key_id;
 END IF;
 v_ack:=jsonb_build_object('federation_version',1,'request_id',p_request,'issuer_uri',p_issuer_uri,'key_id',p_key_id,'key_sha256',v_sha,'enabled',p_enabled);
 RETURN private.saker_federation_request_record(private.saker_federation_operator_principal(p_operator),p_request,'trust_issuer',v_input,v_ack);
END $$;
CREATE FUNCTION public.saker_federation_remote_reports(p_operator uuid,p_session uuid,p_limit integer DEFAULT 20,p_before text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_row record;v_items jsonb:='[]'::jsonb;v_seen integer:=0;v_more boolean:=false;v_cursor text;v_micros bigint;v_key text;BEGIN
 PERFORM private.saker_federation_operator(p_operator,p_session);
 PERFORM private.saker_federation_cursor(p_limit,p_before);
 IF p_before IS NOT NULL THEN v_micros:=split_part(p_before,'|',1)::bigint;v_key:=substr(p_before,strpos(p_before,'|')+1);END IF;
 FOR v_row IN SELECT rr.*,private.saker_federation_micros(rr.created_at)AS micros FROM private.saker_federation_remote_reports rr
  WHERE p_before IS NULL OR private.saker_federation_micros(rr.created_at)<v_micros OR(private.saker_federation_micros(rr.created_at)=v_micros AND rr.report_id::text COLLATE "C"<v_key COLLATE "C")
  ORDER BY rr.created_at DESC,rr.report_id::text COLLATE "C" DESC LIMIT p_limit+1 LOOP
  v_seen:=v_seen+1;IF v_seen>p_limit THEN v_more:=true;EXIT;END IF;
  v_items:=v_items||jsonb_build_array(jsonb_build_object('report_id',v_row.report_id,'recipient_actor',v_row.recipient_actor,'remote_actor',v_row.remote_actor,'object_uri',v_row.object_uri,'reason',v_row.reason,'note',v_row.note,'activity_id',v_row.activity_id,'status',v_row.status,'created_at',private.saker_federation_time(v_row.created_at)));
  v_cursor:=v_row.micros::text||'|'||v_row.report_id::text;
 END LOOP;
 RETURN jsonb_build_object('federation_version',1,'items',v_items,'next_before',CASE WHEN v_more THEN v_cursor END);
END $$;

-- Service RPCs (executor only).
CREATE FUNCTION public.saker_federation_refresh_peer(p_actor text,p_key_id text,p_key_sha256 text,p_public_key_pem text,p_key_epoch bigint,p_inbox_uri text,p_discovery_sha256 text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_peer private.saker_federation_peers;v_rotated boolean;BEGIN
 PERFORM private.saker_federation_executor();
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 SELECT * INTO v_peer FROM private.saker_federation_peers WHERE actor_uri=p_actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Peer unavailable' USING ERRCODE='P0002';END IF;
 IF p_key_id IS NULL OR octet_length(p_key_id)NOT BETWEEN 1 AND 2048 OR p_key_epoch IS NULL OR p_key_epoch NOT BETWEEN 1 AND 9007199254740991 OR p_discovery_sha256 IS NULL OR p_discovery_sha256!~'^[a-f0-9]{64}$'
  OR NOT COALESCE(private.saker_federation_uri(p_inbox_uri),false)OR private.saker_federation_origin(p_inbox_uri)IS DISTINCT FROM private.saker_federation_origin(p_actor)
  OR private.saker_federation_key_digest(p_public_key_pem)IS DISTINCT FROM p_key_sha256 THEN RAISE EXCEPTION 'Invalid peer refresh' USING ERRCODE='22023';END IF;
 v_rotated:=v_peer.key_id IS DISTINCT FROM p_key_id OR v_peer.key_sha256 IS DISTINCT FROM p_key_sha256 OR v_peer.key_epoch IS DISTINCT FROM p_key_epoch;
 IF v_rotated THEN
  IF p_key_epoch<=v_peer.key_epoch OR v_peer.key_sha256=p_key_sha256 OR EXISTS(SELECT 1 FROM private.saker_federation_peer_key_history h WHERE h.actor_uri=p_actor AND h.key_sha256=p_key_sha256)THEN RAISE EXCEPTION 'Peer key rotation conflict' USING ERRCODE='23505';END IF;
  -- The retired key stays acceptable on inbound signatures for 24 hours.
  INSERT INTO private.saker_federation_peer_key_history(actor_uri,key_epoch,key_id,key_sha256,public_key_pem,retired_at)VALUES(v_peer.actor_uri,v_peer.key_epoch,v_peer.key_id,v_peer.key_sha256,v_peer.public_key_pem,now());
 END IF;
 -- Only a real change fires the existing peer cancel trigger.
 UPDATE private.saker_federation_peers SET key_id=p_key_id,key_sha256=p_key_sha256,public_key_pem=p_public_key_pem,key_epoch=p_key_epoch,inbox_uri=p_inbox_uri
 WHERE actor_uri=p_actor AND(v_rotated OR inbox_uri IS DISTINCT FROM p_inbox_uri);
 UPDATE private.saker_federation_peer_cards SET key_epoch=p_key_epoch,key_sha256=p_key_sha256,discovery_sha256=p_discovery_sha256 WHERE actor_uri=p_actor;
 RETURN jsonb_build_object('federation_version',1,'actor_uri',p_actor,'key_epoch',p_key_epoch,'rotated',v_rotated);
END $$;
-- Postgres has no Ed25519 verify: the API verifies the attestation with Node
-- crypto against the pinned key returned by saker_federation_issuer, then
-- records the result here. SQL still requires an enabled pinned issuer key that
-- matches both the stored attestation key id and the event issuer.
CREATE FUNCTION public.saker_federation_mark_issuer_verified(p_object_uri text,p_key_id text,p_verified boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_object private.saker_federation_remote_objects;v_issuer private.saker_federation_issuers;BEGIN
 PERFORM private.saker_federation_executor();
 SELECT * INTO v_object FROM private.saker_federation_remote_objects WHERE object_uri=p_object_uri FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Remote object unavailable' USING ERRCODE='P0002';END IF;
 IF p_verified IS NULL OR v_object.kind<>'passport_result' OR v_object.issuer_attestation IS NULL OR v_object.issuer_attestation->>'key_id' IS DISTINCT FROM p_key_id THEN RAISE EXCEPTION 'Issuer attestation unavailable' USING ERRCODE='22023';END IF;
 IF p_verified THEN
  SELECT * INTO v_issuer FROM private.saker_federation_issuers WHERE key_id=p_key_id AND enabled FOR SHARE;
  IF NOT FOUND OR v_object.tombstoned_at IS NOT NULL OR v_issuer.issuer_uri IS DISTINCT FROM v_object.body_text::jsonb#>>'{object,saker:publication,projection,event,issuer}' THEN RAISE EXCEPTION 'Pinned issuer required' USING ERRCODE='42501';END IF;
 END IF;
 UPDATE private.saker_federation_remote_objects SET issuer_verified=p_verified WHERE object_uri=p_object_uri;
 RETURN jsonb_build_object('federation_version',1,'object_uri',p_object_uri,'issuer_verified',p_verified);
END $$;
CREATE FUNCTION public.saker_federation_issuer(p_key_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN
 PERFORM private.saker_federation_executor();
 RETURN(SELECT jsonb_build_object('federation_version',1,'issuer_uri',i.issuer_uri,'key_id',i.key_id,'key_sha256',i.key_sha256,'public_key_pem',i.public_key_pem,'enabled',i.enabled)FROM private.saker_federation_issuers i WHERE i.key_id=p_key_id);
END $$;

-- An outbound activity from an actor without an enabled signing key can never
-- be delivered; refuse it at enqueue instead of leaving an unsignable job.
CREATE OR REPLACE FUNCTION private.saker_federation_queue_job()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 IF NOT EXISTS(SELECT 1 FROM private.saker_federation_local_keys k WHERE k.actor_id=NEW.local_actor AND k.enabled)THEN RAISE EXCEPTION 'Federation signing key unavailable' USING ERRCODE='42501';END IF;
 INSERT INTO private.saker_federation_jobs(local_actor,actor_uri,activity_id,recipient_actor,inbox_uri,local_key_id,local_key_epoch,local_key_sha256,peer_key_epoch,peer_key_sha256)
 SELECT NEW.local_actor,NEW.actor_uri,NEW.activity_id,NEW.recipient_actor,p.inbox_uri,k.key_id,k.key_epoch,k.key_sha256,p.key_epoch,p.key_sha256
 FROM private.saker_federation_peers p JOIN private.saker_federation_local_keys k ON k.actor_id=NEW.local_actor WHERE p.actor_uri=NEW.recipient_actor;
 IF NOT FOUND THEN RAISE EXCEPTION 'Admitted dispatch peer unavailable' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $$;
-- The merged migration graph carries both the released sync lineage (planner and
-- nutrition lock barriers before the deletion core) and the self-host publication
-- purges; the final definition composes both so neither path's safeguards are lost.
CREATE OR REPLACE FUNCTION public.delete_account_owned_data(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM auth.users AS account WHERE account.id=p_user_id FOR UPDATE;
 -- An erased federation account keeps its actor and signing authority until
 -- every tombstone job is terminal: deleting it earlier would discard the
 -- queued tombstones and leave the remote copies live.
 IF EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones t JOIN private.saker_publication_actors a ON a.actor_id=t.local_actor WHERE a.owner_id=p_user_id)
  AND EXISTS(SELECT 1 FROM private.saker_federation_jobs j JOIN private.saker_publication_actors a ON a.actor_id=j.local_actor WHERE a.owner_id=p_user_id AND j.state IN('queued','leased'))THEN
  RAISE EXCEPTION 'Federation erasure is still delivering its tombstones.' USING ERRCODE='55000';
 END IF;
 LOCK TABLE public.weight_logs,public.water_logs IN SHARE ROW EXCLUSIVE MODE;
 PERFORM private.saker_planner_lock_tables();
 LOCK TABLE public.custom_foods,public.recipes,public.nutrition_goal_plans,
  public.nutrition_goal_preferences,public.food_logs,public.fasting_sessions,
  public.library_favorites,public.recipe_ingredients,public.nutrition_goal_targets,
  public.nutrition_checkins,public.tdee_excluded_days IN SHARE ROW EXCLUSIVE MODE;
 PERFORM private.saker_publication_purge_reports(p_user_id);
 PERFORM private.saker_actor_card_purge(p_user_id);
 RETURN private.saker_sync_delete_account_owned_data_core(p_user_id);
END $$;
ALTER FUNCTION public.delete_account_owned_data(uuid)OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_account_owned_data(uuid)FROM PUBLIC,anon,authenticated,saker_publication_executor,saker_federation_executor,saker_federation_dispatch;
GRANT EXECUTE ON FUNCTION public.delete_account_owned_data(uuid)TO service_role;
DO $$DECLARE f record;BEGIN
 FOR f IN SELECT p.oid::regprocedure AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE(n.nspname='private' AND p.proname IN('saker_federation_origin','saker_federation_path','saker_federation_content_context','saker_federation_instant','saker_federation_date','saker_federation_text','saker_federation_time','saker_federation_micros','saker_federation_cursor','saker_federation_key_digest','saker_federation_request_replay','saker_federation_request_record','saker_federation_refused','saker_federation_follows','saker_federation_home','saker_federation_visible','saker_federation_item','saker_federation_operator','saker_federation_projection','saker_publication_validate','saker_publication_validate_base','saker_federation_validate_content','saker_federation_enqueue','saker_federation_cancel_jobs','saker_federation_apply','saker_federation_apply_content','saker_federation_policy','saker_publication_unversion','saker_federation_previous_keys'))
  OR(n.nspname='public' AND p.proname IN('saker_federation_receive','saker_federation_publish','saker_federation_withdraw','saker_federation_interact','saker_federation_block','saker_federation_rotate_key','saker_federation_erase','saker_federation_erase_status','saker_federation_feed','saker_federation_object','saker_federation_notifications','saker_federation_mark_notifications','saker_federation_publication_status','saker_federation_blocks','saker_federation_collection','saker_federation_public_object','saker_federation_defederate','saker_federation_trust_issuer','saker_federation_remote_reports','saker_federation_refresh_peer','saker_federation_mark_issuer_verified','saker_federation_issuer','saker_federation_dispatch_permit','saker_federation_dispatch_finish','saker_federation_resolve_command','saker_federation_publication_source','saker_federation_discovery','saker_federation_peer'))LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch',f.signature);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.saker_federation_receive(uuid,text,text,text,bigint,text,bigint,bigint,text),public.saker_federation_publish(uuid,uuid,uuid,uuid,text),public.saker_federation_withdraw(uuid,uuid,uuid,uuid,text),public.saker_federation_interact(uuid,uuid,uuid,text),public.saker_federation_block(uuid,uuid,uuid,text,boolean),public.saker_federation_rotate_key(uuid,uuid,uuid,text,text,text),public.saker_federation_erase(uuid,uuid,uuid),public.saker_federation_erase_status(uuid,uuid,uuid),public.saker_federation_feed(uuid,uuid,integer,text),public.saker_federation_object(uuid,uuid,text),public.saker_federation_notifications(uuid,uuid,integer,text),public.saker_federation_mark_notifications(uuid,uuid,uuid,text),public.saker_federation_publication_status(uuid,uuid,uuid),public.saker_federation_blocks(uuid,uuid),public.saker_federation_collection(uuid,text,integer,text),public.saker_federation_public_object(uuid),public.saker_federation_defederate(uuid,uuid,uuid,text,boolean),public.saker_federation_trust_issuer(uuid,uuid,uuid,text,text,text,boolean),public.saker_federation_remote_reports(uuid,uuid,integer,text),public.saker_federation_refresh_peer(text,text,text,text,bigint,text,text),public.saker_federation_mark_issuer_verified(text,text,boolean),public.saker_federation_issuer(text),public.saker_federation_resolve_command(uuid,uuid,text,uuid,text),public.saker_federation_publication_source(uuid,uuid,uuid),public.saker_federation_discovery(uuid,text),public.saker_federation_peer(text)TO saker_federation_executor;
GRANT EXECUTE ON FUNCTION public.saker_federation_dispatch_permit(uuid,uuid,uuid),public.saker_federation_dispatch_finish(uuid,uuid,uuid,uuid,text,jsonb)TO saker_federation_dispatch;
COMMENT ON FUNCTION public.saker_federation_mark_issuer_verified(text,text,boolean)IS 'Executor-only. Records an API-side Ed25519 verification against an enabled operator-pinned issuer key; never accepts issuer_verified from the wire.';
COMMENT ON FUNCTION public.saker_federation_refresh_peer(text,text,text,text,bigint,text,text)IS 'Executor-only re-discovery custody. A rotated key moves to peer_key_history with retired_at=now() and stays inbound-acceptable for 24 hours.';
-- Private sync for weight goals and private preferences. The five RPC bodies
-- below are verbatim copies of migration 20261028170058 with only the domain and
-- entity allowlists widened; older domains behave exactly as before.
CREATE OR REPLACE FUNCTION private.saker_sync_allocate_cursor(
  p_user_id uuid,
  p_domain text
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  allocated_cursor bigint;
BEGIN
  IF p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'nutrition', 'health', 'weight_goals', 'private_preferences', 'workout') THEN
    RAISE EXCEPTION 'Unknown sync domain.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.sync_streams (user_id, domain)
  VALUES (p_user_id, p_domain)
  ON CONFLICT (user_id, domain) DO NOTHING;

  -- The row update is deliberately held until transaction end. A competing
  -- writer for the same account/domain cannot allocate its cursor until this
  -- transaction commits (or rolls back), so cursor order is commit order and
  -- rolled-back writes leave no gap.
  UPDATE private.sync_streams AS stream
  SET
    current_cursor = stream.current_cursor + 1,
    updated_at = pg_catalog.clock_timestamp()
  WHERE stream.user_id = p_user_id
    AND stream.domain = p_domain
    AND stream.current_cursor < 9007199254740991
  RETURNING stream.current_cursor INTO allocated_cursor;

  IF allocated_cursor IS NULL THEN
    RAISE EXCEPTION 'The sync cursor is exhausted.'
      USING ERRCODE = '22003';
  END IF;

  RETURN allocated_cursor;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_record_change(
  p_user_id uuid,
  p_domain text,
  p_entity_type text,
  p_entity_id uuid,
  p_server_version bigint,
  p_change_type text,
  p_record jsonb,
  p_changed_at timestamp with time zone,
  p_require_absent boolean
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  allocated_cursor bigint;
  affected_rows bigint;
BEGIN
  IF NOT (
    (p_domain = 'weight' AND p_entity_type = 'weight_entry')
    OR (p_domain = 'water' AND p_entity_type = 'water_entry')
    OR (p_domain = 'workouts' AND p_entity_type = 'workout')
    OR (p_domain = 'workout' AND p_entity_type IN ('workout','routine','custom_exercise'))
    OR (p_domain = 'custom_exercises' AND p_entity_type = 'custom_exercise')
    OR (p_domain = 'routines' AND p_entity_type = 'routine')
    OR (p_domain = 'health' AND p_entity_type IN ('health_activity','health_summary'))
    OR (p_domain = 'nutrition' AND p_entity_type IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision'))
    OR (p_domain = 'planner' AND p_entity_type IN ('training_program','planned_workout','planned_recovery','recovery_session'))
    OR (p_domain = 'weight_goals' AND p_entity_type = 'weight_goal')
    OR (p_domain = 'private_preferences' AND p_entity_type = 'private_preference')
  ) THEN
    RAISE EXCEPTION 'Entity type does not match sync domain.'
      USING ERRCODE = '22023';
  END IF;

  IF p_server_version NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'Invalid server revision.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT (
    (
      p_change_type = 'upsert'
      AND p_record IS NOT NULL
      AND pg_catalog.jsonb_typeof(p_record) = 'object'
    )
    OR (p_change_type = 'delete' AND p_record IS NULL)
  ) THEN
    RAISE EXCEPTION 'Invalid canonical change.'
      USING ERRCODE = '22023';
  END IF;

  allocated_cursor := private.saker_sync_allocate_cursor(
    p_user_id,
    p_domain
  );

  IF p_require_absent THEN
    INSERT INTO private.sync_entities (
      user_id,
      domain,
      entity_type,
      entity_id,
      server_version,
      change_type,
      record,
      changed_at,
      deleted_at
    )
    VALUES (
      p_user_id,
      p_domain,
      p_entity_type,
      p_entity_id,
      p_server_version,
      p_change_type,
      p_record,
      p_changed_at,
      CASE WHEN p_change_type = 'delete' THEN p_changed_at END
    )
    ON CONFLICT (user_id, domain, entity_id) DO NOTHING;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    IF affected_rows <> 1 THEN
      RAISE EXCEPTION 'A sync entity cannot be recreated with the same UUID.'
        USING ERRCODE = '23505';
    END IF;
  ELSE
    UPDATE private.sync_entities AS entity
    SET
      entity_type = p_entity_type,
      server_version = p_server_version,
      change_type = p_change_type,
      record = p_record,
      changed_at = p_changed_at,
      deleted_at = CASE
        WHEN p_change_type = 'delete' THEN p_changed_at
      END
    WHERE entity.user_id = p_user_id
      AND entity.domain = p_domain
      AND entity.entity_id = p_entity_id
      AND entity.entity_type = p_entity_type
      AND entity.server_version < p_server_version;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    IF affected_rows <> 1 THEN
      RAISE EXCEPTION
        'A captured sync revision is missing or non-monotonic.'
        USING ERRCODE = '55000';
    END IF;
  END IF;

  INSERT INTO private.sync_changes (
    user_id,
    domain,
    cursor,
    entity_type,
    entity_id,
    change_type,
    server_version,
    record,
    changed_at
  )
  VALUES (
    p_user_id,
    p_domain,
    allocated_cursor,
    p_entity_type,
    p_entity_id,
    p_change_type,
    p_server_version,
    p_record,
    p_changed_at
  );

  RETURN allocated_cursor;
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_push_impl(p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := private.saker_sync_require_caller();
  request_id uuid;
  protocol_version integer;
  client_version bigint;
  sent_time timestamp with time zone;
  server_time timestamp with time zone := pg_catalog.clock_timestamp();
  commands jsonb;
  operation jsonb;
  operation_results jsonb := '[]'::jsonb;
  operation_count integer;
  first_device uuid;
  lock_domain text;
BEGIN
  IF NOT coalesce(private.saker_sync_has_exact_keys(
    p_request,
    ARRAY[
      'request_id',
      'protocol_version',
      'client_version',
      'sent_at',
      'commands'
    ]::text[]
  ), false) THEN
    RAISE EXCEPTION 'Push request has an invalid shape.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_request -> 'request_id') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'protocol_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'client_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'sent_at') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'commands') <> 'array' THEN
    RAISE EXCEPTION 'Push request fields have invalid JSON types.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT coalesce(
    private.saker_sync_is_uuid_v7_text(p_request ->> 'request_id'),
    false
  )
    OR NOT coalesce(
      private.saker_sync_is_offset_timestamp(p_request ->> 'sent_at'),
      false
    )
    OR (p_request ->> 'protocol_version')::numeric <> 1
    OR (p_request ->> 'client_version')::numeric < 1
    OR (p_request ->> 'client_version')::numeric > 9007199254740991
    OR (p_request ->> 'client_version')::numeric <>
      pg_catalog.trunc((p_request ->> 'client_version')::numeric) THEN
    RAISE EXCEPTION 'Push request scalar values are invalid.'
      USING ERRCODE = '22023';
  END IF;

  request_id := (p_request ->> 'request_id')::uuid;
  protocol_version := (p_request ->> 'protocol_version')::integer;
  client_version := (p_request ->> 'client_version')::bigint;
  sent_time := (p_request ->> 'sent_at')::timestamptz;
  commands := p_request -> 'commands';

  operation_count := pg_catalog.jsonb_array_length(commands);
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('health_activity','health_summary'))
    AND (operation_count<>1 OR octet_length(p_request::text)>8454144) THEN
    RAISE EXCEPTION 'Health push requires one bounded observation.' USING ERRCODE='22023';
  END IF;
  IF operation_count NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'A push must contain 1 through 100 operations.'
      USING ERRCODE = '22023';
  END IF;

  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  LOOP
    IF NOT coalesce(private.saker_sync_has_exact_keys(
      operation,
      ARRAY[
        'operation_id',
        'device_id',
        'entity_type',
        'entity_id',
        'command',
        'base_version',
        'payload_version',
        'created_at',
        'payload'
      ]::text[]
    ), false)
      OR pg_catalog.jsonb_typeof(operation -> 'operation_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'device_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'entity_type') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'entity_id') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'command') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'base_version') <> 'number'
      OR pg_catalog.jsonb_typeof(operation -> 'payload_version') <> 'number'
      OR pg_catalog.jsonb_typeof(operation -> 'created_at') <> 'string'
      OR pg_catalog.jsonb_typeof(operation -> 'payload') <> 'object' THEN
      RAISE EXCEPTION 'A sync operation has invalid JSON field types.'
        USING ERRCODE = '22023';
    END IF;

    IF NOT coalesce(
      private.saker_sync_is_uuid_v7_text(operation ->> 'operation_id'),
      false
    )
      OR NOT coalesce(
        private.saker_sync_is_uuid_v7_text(operation ->> 'device_id'),
        false
      )
      OR NOT coalesce(
        private.saker_sync_is_uuid_text(operation ->> 'entity_id'),
        false
      )
      OR NOT coalesce(
        private.saker_sync_is_offset_timestamp(operation ->> 'created_at'),
        false
      )
      OR (operation ->> 'base_version')::numeric < 0
      OR (operation ->> 'base_version')::numeric > 9007199254740991
      OR (operation ->> 'base_version')::numeric <>
        pg_catalog.trunc((operation ->> 'base_version')::numeric)
      OR (operation ->> 'payload_version')::numeric <> 1 THEN
      RAISE EXCEPTION 'A sync operation has invalid scalar values.'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF (
    SELECT pg_catalog.count(*) <> pg_catalog.count(
      DISTINCT item ->> 'operation_id'
    )
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  ) THEN
    RAISE EXCEPTION 'A push contains duplicate operation IDs.'
      USING ERRCODE = '22023';
  END IF;

  IF (
    SELECT pg_catalog.count(*) <> pg_catalog.count(
      DISTINCT (item ->> 'entity_type') || ':' || (item ->> 'entity_id')
    )
    FROM pg_catalog.jsonb_array_elements(commands) AS item
  ) THEN
    RAISE EXCEPTION 'A push contains duplicate entity aggregates.'
      USING ERRCODE = '22023';
  END IF;

  SELECT (item ->> 'device_id')::uuid
  INTO first_device
  FROM pg_catalog.jsonb_array_elements(commands) AS item
  LIMIT 1;

  IF EXISTS (SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')) THEN
    LOCK TABLE public.food_logs, public.fasting_sessions, public.recipes, public.custom_foods, public.library_favorites, public.nutrition_goal_plans, public.nutrition_checkins, public.nutrition_goal_preferences, public.tdee_excluded_days, public.recipe_ingredients, public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE (item ->> 'device_id')::uuid <> first_device
  ) THEN
    RAISE EXCEPTION 'Every operation must use the same device.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' NOT IN ('health_activity','health_summary','weight_entry', 'water_entry', 'workout', 'custom_exercise', 'routine', 'training_program', 'planned_workout', 'planned_recovery', 'recovery_session', 'food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision','weight_goal','private_preference')
  ) THEN
    RAISE EXCEPTION 'A push contains an unsupported entity type.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.saker_sync_lock_account(caller_id);

  -- P5 must coexist with legacy clients that write these public tables
  -- directly and acquire a stream lock only from their row trigger. Acquire
  -- the per-domain table barriers before any stream lock or domain mutation,
  -- always Weight then Water. This lets in-flight legacy writes finish and
  -- prevents new legacy writes from producing the inverse domain->stream
  -- lock order while this push owns stream rows. SHARE ROW EXCLUSIVE leaves
  -- reads available but intentionally serializes all writers per requested
  -- pilot domain; a later minimum-client cutover can replace this temporary
  -- compatibility cost with a narrower protocol-owned write path.
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'weight_entry'
  ) THEN
    LOCK TABLE public.weight_logs IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'water_entry'
  ) THEN
    LOCK TABLE public.water_logs IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  -- Custom definitions precede dependent workout tables in every push. Existing
  -- legacy reference constraints remain authoritative, including in-use deletes.
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('health_activity','health_summary','custom_exercise','routine','workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.user_exercises IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' = 'routine') THEN
    LOCK TABLE public.routines, public.routine_exercises, public.routine_sets IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('health_activity','health_summary','workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.training_programs, public.planned_workouts,
      public.planned_workout_exercises, public.planned_workout_sets,
      public.planned_workout_steps, public.planned_recovery_sessions,
      public.recovery_sessions, public.health_activities IN SHARE ROW EXCLUSIVE MODE;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
    WHERE item ->> 'entity_type' IN ('health_activity','health_summary','workout','training_program','planned_workout','planned_recovery','recovery_session')) THEN
    LOCK TABLE public.workouts, public.workout_exercises, public.exercise_sets
      IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  -- Device validation follows the domain barriers. Supported account deletion
  -- mutates Weight/Water before deleting auth.users (which cascades devices),
  -- so taking the device row first would recreate a table->device / device->
  -- table cycle. Pull and snapshot do not acquire public-domain table locks;
  -- their device->stream order therefore remains independent of this barrier.
  PERFORM private.saker_sync_require_device(
    caller_id,
    first_device,
    client_version
  );

  -- Acquire idempotency locks in stable order before domain work so concurrent
  -- overlapping batches cannot deadlock by presenting operation IDs in a
  -- different order.
  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) AS item
    ORDER BY item ->> 'operation_id'
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        caller_id::text || ':' || (operation ->> 'operation_id'),
        53414
      )
    );
  END LOOP;

  -- A mixed-domain batch still returns operation results in caller order, but
  -- it acquires every needed stream row in one global order first. Reversed
  -- Weight/Water batches therefore cannot deadlock on the per-domain cursor
  -- allocator.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('health_activity','health_summary')) THEN
    LOCK TABLE public.health_daily_summaries IN SHARE ROW EXCLUSIVE MODE;
  END IF;

  FOR lock_domain IN
    SELECT requested.domain
    FROM (
      SELECT DISTINCT CASE item ->> 'entity_type'
        WHEN 'health_activity' THEN 'health'
        WHEN 'health_summary' THEN 'health'
        WHEN 'weight_entry' THEN 'weight'
        WHEN 'water_entry' THEN 'water'
        WHEN 'workout' THEN 'workouts'
        WHEN 'custom_exercise' THEN 'custom_exercises'
        WHEN 'routine' THEN 'routines'
        WHEN 'food_log' THEN 'nutrition'
        WHEN 'fasting_session' THEN 'nutrition'
        WHEN 'recipe' THEN 'nutrition'
        WHEN 'custom_food' THEN 'nutrition'
        WHEN 'library_favorite' THEN 'nutrition'
        WHEN 'nutrition_goal' THEN 'nutrition'
        WHEN 'nutrition_checkin' THEN 'nutrition'
        WHEN 'nutrition_preferences' THEN 'nutrition'
        WHEN 'tdee_day_decision' THEN 'nutrition'
        WHEN 'weight_goal' THEN 'weight_goals'
        WHEN 'private_preference' THEN 'private_preferences'
        ELSE 'planner'
      END AS domain
      FROM pg_catalog.jsonb_array_elements(commands) AS item
      UNION
      SELECT 'planner' WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(commands) c WHERE c->>'entity_type' IN ('health_activity','health_summary'))
      UNION
      SELECT 'workouts' WHERE EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(commands) AS item
        WHERE item->>'entity_type' IN ('training_program','planned_workout','planned_recovery','recovery_session'))
    ) AS requested
    ORDER BY requested.domain
  LOOP
    INSERT INTO private.sync_streams (user_id, domain)
    VALUES (caller_id, lock_domain)
    ON CONFLICT (user_id, domain) DO NOTHING;

    PERFORM 1
    FROM private.sync_streams AS stream
    WHERE stream.user_id = caller_id
      AND stream.domain = lock_domain
    FOR UPDATE;
  END LOOP;

  FOR operation IN
    SELECT item
    FROM pg_catalog.jsonb_array_elements(commands) WITH ORDINALITY
      AS ordered_item(item, ordinal)
    ORDER BY ordinal
  LOOP
    operation_results := operation_results || pg_catalog.jsonb_build_array(
      private.saker_sync_apply_operation(
        caller_id,
        request_id,
        client_version,
        operation,
        server_time
      )
    );
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'request_id', request_id,
    'request_status', 'accepted',
    'server_time', server_time,
    'operation_results', operation_results
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_pull_impl(
  p_device_id uuid,
  p_domain text,
  p_protocol_version integer,
  p_client_version bigint,
  p_after_cursor bigint,
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  caller_id uuid := private.saker_sync_require_caller();
  server_time timestamp with time zone := pg_catalog.clock_timestamp();
  high_water_cursor bigint;
  retention_floor bigint;
  next_cursor bigint;
  has_more boolean;
  page_records jsonb;
BEGIN
  IF NOT coalesce(
    private.saker_sync_is_uuid_v7(p_device_id),
    false
  ) THEN
    RAISE EXCEPTION 'device_id must be UUIDv7.'
      USING ERRCODE = '22023';
  END IF;
  IF p_domain IS NULL OR p_domain NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'nutrition', 'health', 'weight_goals', 'private_preferences', 'workout') THEN
    RAISE EXCEPTION 'domain is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_protocol_version IS NULL OR p_protocol_version <> 1 THEN
    RAISE EXCEPTION 'protocol_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_client_version IS NULL
    OR p_client_version NOT BETWEEN 1 AND 9007199254740991 THEN
    RAISE EXCEPTION 'client_version is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF p_after_cursor IS NULL
    OR p_after_cursor NOT BETWEEN 0 AND 9007199254740991 THEN
    RAISE EXCEPTION 'after_cursor is invalid.'
      USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 OR (p_domain='health' AND p_limit<>1) THEN
    RAISE EXCEPTION 'limit is invalid.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM private.saker_sync_lock_account(caller_id);

  PERFORM private.saker_sync_require_device(
    caller_id,
    p_device_id,
    p_client_version
  );

  IF p_domain='nutrition' THEN
    LOCK TABLE public.food_logs, public.fasting_sessions, public.recipes, public.custom_foods, public.library_favorites, public.nutrition_goal_plans, public.nutrition_checkins, public.nutrition_goal_preferences, public.tdee_excluded_days, public.recipe_ingredients, public.nutrition_goal_targets IN SHARE ROW EXCLUSIVE MODE;
    INSERT INTO public.nutrition_goal_preferences(user_id) VALUES(caller_id) ON CONFLICT(user_id) DO NOTHING;
    SET CONSTRAINTS public.saker_nutrition_capture IMMEDIATE;
    SET CONSTRAINTS public.saker_nutrition_capture DEFERRED;
  END IF;

  INSERT INTO private.sync_streams (user_id, domain)
  VALUES (caller_id, p_domain)
  ON CONFLICT (user_id, domain) DO NOTHING;

  SELECT stream.current_cursor, stream.retention_floor_cursor
  INTO high_water_cursor, retention_floor
  FROM private.sync_streams AS stream
  WHERE stream.user_id = caller_id
    AND stream.domain = p_domain
  FOR UPDATE;

  IF p_after_cursor > high_water_cursor THEN
    RAISE EXCEPTION 'after_cursor is ahead of the server stream.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.sync_checkpoints (
    user_id,
    device_id,
    domain,
    acknowledged_cursor,
    created_at,
    updated_at
  )
  VALUES (
    caller_id,
    p_device_id,
    p_domain,
    p_after_cursor,
    server_time,
    server_time
  )
  ON CONFLICT (user_id, device_id, domain) DO UPDATE
  SET
    acknowledged_cursor = greatest(
      private.sync_checkpoints.acknowledged_cursor,
      EXCLUDED.acknowledged_cursor
    ),
    updated_at = EXCLUDED.updated_at;

  IF p_domain IN ('planner','nutrition','health') OR p_after_cursor < retention_floor THEN
    RETURN private.saker_sync_create_snapshot(
      caller_id,
      p_device_id,
      p_domain,
      server_time
    );
  END IF;

  WITH bounded_changes AS (
    SELECT
      change.cursor,
      change.entity_type,
      change.entity_id,
      change.change_type,
      change.server_version,
      change.record,
      change.changed_at,
      pg_catalog.row_number() OVER (ORDER BY change.cursor) AS page_ordinal
    FROM private.sync_changes AS change
    WHERE change.user_id = caller_id
      AND change.domain = p_domain
      AND change.cursor > p_after_cursor
      AND change.cursor <= high_water_cursor
    ORDER BY change.cursor
    LIMIT p_limit + 1
  )
  SELECT
    coalesce(
      pg_catalog.jsonb_agg(
        (pg_catalog.jsonb_build_object(
          'cursor', page.cursor,
          'entity_type', page.entity_type,
          'entity_id', page.entity_id,
          'change_type', page.change_type,
          'version', page.server_version,
          'changed_at', page.changed_at
        ) || CASE WHEN page.record IS NULL THEN '{}'::jsonb
          ELSE pg_catalog.jsonb_build_object('record', page.record) END)
        ORDER BY page.cursor
      ) FILTER (WHERE page.page_ordinal <= p_limit),
      '[]'::jsonb
    ),
    coalesce(
      pg_catalog.max(page.cursor) FILTER (
        WHERE page.page_ordinal <= p_limit
      ),
      p_after_cursor
    ),
    pg_catalog.count(*) > p_limit
  INTO page_records, next_cursor, has_more
  FROM bounded_changes AS page;

  RETURN pg_catalog.jsonb_build_object(
    'pull_status', 'changes',
    'domain', p_domain,
    'from_cursor', p_after_cursor,
    'next_cursor', next_cursor,
    'has_more', has_more,
    'server_time', server_time,
    'changes', page_records
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.saker_sync_snapshot_impl(p_request jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller_id uuid := private.saker_sync_require_caller();
  v_server_time timestamp with time zone := pg_catalog.clock_timestamp();
  v_device_id uuid;
  v_domain_name text;
  v_protocol_version integer;
  v_client_version bigint;
  v_snapshot_cursor bigint;
  v_plaintext_token text;
  v_requested_limit integer;
  v_supplied_page_token text;
  v_session_row private.sync_snapshot_sessions%ROWTYPE;
  v_start_ordinal bigint := 0;
  v_has_more boolean;
  v_page_records jsonb;
  v_next_token text;
BEGIN
  IF NOT (
    coalesce(private.saker_sync_has_exact_keys(
      p_request,
      ARRAY[
        'device_id',
        'domain',
        'protocol_version',
        'client_version',
        'snapshot_cursor',
        'resync_token',
        'limit'
      ]::text[]
    ), false)
    OR coalesce(private.saker_sync_has_exact_keys(
      p_request,
      ARRAY[
        'device_id',
        'domain',
        'protocol_version',
        'client_version',
        'snapshot_cursor',
        'resync_token',
        'page_token',
        'limit'
      ]::text[]
    ), false)
  ) THEN
    RAISE EXCEPTION 'Snapshot request has an invalid shape.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_request -> 'device_id') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'domain') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'protocol_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'client_version') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'snapshot_cursor') <> 'number'
    OR pg_catalog.jsonb_typeof(p_request -> 'resync_token') <> 'string'
    OR pg_catalog.jsonb_typeof(p_request -> 'limit') <> 'number'
    OR (
      p_request ? 'page_token'
      AND pg_catalog.jsonb_typeof(p_request -> 'page_token') <> 'string'
    ) THEN
    RAISE EXCEPTION 'Snapshot request fields have invalid JSON types.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT coalesce(
    private.saker_sync_is_uuid_v7_text(p_request ->> 'device_id'),
    false
  )
    OR (p_request ->> 'protocol_version')::numeric <> 1
    OR (p_request ->> 'client_version')::numeric < 1
    OR (p_request ->> 'client_version')::numeric > 9007199254740991
    OR (p_request ->> 'client_version')::numeric <>
      pg_catalog.trunc((p_request ->> 'client_version')::numeric)
    OR (p_request ->> 'snapshot_cursor')::numeric < 0
    OR (p_request ->> 'snapshot_cursor')::numeric > 9007199254740991
    OR (p_request ->> 'snapshot_cursor')::numeric <>
      pg_catalog.trunc((p_request ->> 'snapshot_cursor')::numeric)
    OR (p_request ->> 'limit')::numeric < 1
    OR (p_request ->> 'limit')::numeric > 1000
    OR (p_request ->> 'limit')::numeric <>
      pg_catalog.trunc((p_request ->> 'limit')::numeric) THEN
    RAISE EXCEPTION 'Snapshot request scalar values are invalid.'
      USING ERRCODE = '22023';
  END IF;

  v_device_id := (p_request ->> 'device_id')::uuid;
  v_domain_name := p_request ->> 'domain';
  v_protocol_version := (p_request ->> 'protocol_version')::integer;
  v_client_version := (p_request ->> 'client_version')::bigint;
  v_snapshot_cursor := (p_request ->> 'snapshot_cursor')::bigint;
  v_plaintext_token := p_request ->> 'resync_token';
  v_requested_limit := (p_request ->> 'limit')::integer;
  IF v_domain_name='health' AND v_requested_limit<>1 THEN
    RAISE EXCEPTION 'Health snapshot requires one observation per page.' USING ERRCODE='22023';
  END IF;

  IF v_domain_name NOT IN ('weight', 'water', 'workouts', 'custom_exercises', 'routines', 'planner', 'nutrition', 'health', 'weight_goals', 'private_preferences', 'workout') THEN
    RAISE EXCEPTION 'domain is unsupported.'
      USING ERRCODE = '22023';
  END IF;
  IF v_plaintext_token IS NULL
    OR pg_catalog.char_length(v_plaintext_token) NOT BETWEEN 1 AND 4096
    OR v_plaintext_token ~ '[[:space:][:cntrl:]]' THEN
    RAISE EXCEPTION 'resync_token is invalid.'
      USING ERRCODE = '22023';
  END IF;

  IF p_request ? 'page_token' THEN
    v_supplied_page_token := p_request ->> 'page_token';
    IF pg_catalog.char_length(v_supplied_page_token) NOT BETWEEN 1 AND 4096
      OR v_supplied_page_token ~ '[[:space:][:cntrl:]]' THEN
      RAISE EXCEPTION 'page_token is invalid.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM private.saker_sync_lock_account(v_caller_id);

  PERFORM private.saker_sync_require_device(
    v_caller_id,
    v_device_id,
    v_client_version
  );

  SELECT session.*
  INTO v_session_row
  FROM private.sync_snapshot_sessions AS session
  WHERE session.user_id = v_caller_id
    AND session.device_id = v_device_id
    AND session.domain = v_domain_name
    AND session.snapshot_cursor = v_snapshot_cursor
    AND session.token_digest = private.saker_sync_token_digest(
      v_plaintext_token
    )
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The resync token is invalid for this replica.'
      USING ERRCODE = '22023';
  END IF;
  IF v_session_row.expires_at <= v_server_time THEN
    RAISE EXCEPTION 'The resync token has expired.'
      USING ERRCODE = '22023';
  END IF;

  IF v_supplied_page_token IS NOT NULL THEN
    SELECT snapshot_record.ordinal
    INTO v_start_ordinal
    FROM private.sync_snapshot_records AS snapshot_record
    WHERE snapshot_record.session_id = v_session_row.session_id
      AND snapshot_record.page_token = v_supplied_page_token;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'page_token is invalid for this snapshot.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  WITH bounded_records AS (
    SELECT
      snapshot_record.ordinal,
      snapshot_record.page_token,
      snapshot_record.entity_type,
      snapshot_record.entity_id,
      snapshot_record.server_version,
      snapshot_record.changed_at,
      snapshot_record.record,
      pg_catalog.row_number() OVER (
        ORDER BY snapshot_record.ordinal
      ) AS page_ordinal
    FROM private.sync_snapshot_records AS snapshot_record
    WHERE snapshot_record.session_id = v_session_row.session_id
      AND snapshot_record.ordinal > v_start_ordinal
    ORDER BY snapshot_record.ordinal
    LIMIT v_requested_limit + 1
  )
  SELECT
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'entity_type', page.entity_type,
          'entity_id', page.entity_id,
          'change_type', 'upsert',
          'version', page.server_version,
          'changed_at', page.changed_at,
          'record', page.record
        ) ORDER BY page.ordinal
      ) FILTER (WHERE page.page_ordinal <= v_requested_limit),
      '[]'::jsonb
    ),
    pg_catalog.count(*) > v_requested_limit,
    (
      pg_catalog.array_agg(
        page.page_token ORDER BY page.ordinal DESC
      ) FILTER (WHERE page.page_ordinal <= v_requested_limit)
    )[1]::text
  INTO v_page_records, v_has_more, v_next_token
  FROM bounded_records AS page;

  IF NOT v_has_more THEN
    UPDATE private.sync_snapshot_sessions AS session
    SET completed_at = coalesce(
      session.completed_at,
      v_server_time
    )
    WHERE session.session_id = v_session_row.session_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'domain', v_domain_name,
    'snapshot_cursor', v_snapshot_cursor,
    'has_more', v_has_more,
    'server_time', v_server_time,
    'records', v_page_records
  ) || CASE WHEN v_has_more THEN
    pg_catalog.jsonb_build_object('next_page_token', v_next_token)
    ELSE '{}'::jsonb END;
END;
$function$;

-- Weight goals and private preferences have no legacy table: the canonical
-- state is the sync entity itself, written only through record_change. Pulled
-- records carry the payload plus server identity/version/time, never owner ids.
CREATE FUNCTION private.saker_sync_is_plain_date(p_value jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $function$
DECLARE v text;
BEGIN
  IF pg_catalog.jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN RETURN false; END IF;
  v := p_value #>> '{}';
  IF v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR v LIKE '0000-%' THEN RETURN false; END IF;
  RETURN pg_catalog.to_char(v::date, 'YYYY-MM-DD') = v;
EXCEPTION WHEN OTHERS THEN RETURN false;
END;
$function$;
CREATE FUNCTION private.saker_sync_weight_goal_valid(p jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $function$
BEGIN
  RETURN coalesce(
    (p ->> 'target_weight_kg')::numeric > 0 AND (p ->> 'target_weight_kg')::numeric <= 1000
    AND (p -> 'start_weight_kg' = 'null'::jsonb OR ((p ->> 'start_weight_kg')::numeric > 0 AND (p ->> 'start_weight_kg')::numeric <= 1000))
    AND private.saker_sync_is_plain_date(p -> 'start_date')
    AND (p -> 'target_date' = 'null'::jsonb OR (private.saker_sync_is_plain_date(p -> 'target_date') AND (p ->> 'target_date')::date >= (p ->> 'start_date')::date))
    AND (p -> 'weekly_rate_kg' = 'null'::jsonb OR pg_catalog.abs((p ->> 'weekly_rate_kg')::numeric) <= 50)
    AND (p -> 'weigh_in_weekday' = 'null'::jsonb OR ((p ->> 'weigh_in_weekday')::numeric BETWEEN 1 AND 7 AND (p ->> 'weigh_in_weekday')::numeric = pg_catalog.trunc((p ->> 'weigh_in_weekday')::numeric)))
    AND p ->> 'mode' IN ('static', 'adaptive'),
    false);
EXCEPTION WHEN OTHERS THEN RETURN false;
END;
$function$;
ALTER FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) RENAME TO saker_sync_apply_health_and_previous_operation;
CREATE FUNCTION private.saker_sync_apply_operation(p_user_id uuid,p_request_id uuid,p_client_version bigint,p_operation jsonb,p_server_time timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE
  v_kind text := p_operation ->> 'entity_type';
  v_op uuid; v_device uuid; v_entity uuid; v_command text; v_base bigint; v_payload jsonb; v_created timestamptz;
  v_domain text; v_digest bytea; v_prior private.sync_receipts%ROWTYPE; v_current private.sync_entities%ROWTYPE;
  v_exists boolean; v_result jsonb; v_record jsonb; v_version bigint; v_newer boolean := false;
BEGIN
  -- Released-line compound operations (the planner/nutrition `expected_effects`
  -- grammar) belong to the released implementation at the bottom of the chain,
  -- which migration 20261027005530 renamed to saker_sync_apply_weight_water_operation
  -- on this graph; both lineages capture into the shared streams.
  IF v_kind IN ('training_program','planned_workout','planned_recovery','recovery_session',
      'food_log','fasting_session','recipe','custom_food','library_favorite','nutrition_goal','nutrition_checkin','nutrition_preferences','tdee_day_decision')
    AND pg_catalog.jsonb_typeof(p_operation -> 'payload') = 'object' AND (p_operation -> 'payload') ? 'expected_effects' THEN
    RETURN private.saker_sync_apply_weight_water_operation(p_user_id, p_request_id, p_client_version, p_operation, p_server_time);
  END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('weight_goal', 'private_preference') THEN
    RETURN private.saker_sync_apply_health_and_previous_operation(p_user_id, p_request_id, p_client_version, p_operation, p_server_time);
  END IF;
  IF NOT coalesce(private.saker_sync_has_exact_keys(p_operation, ARRAY['operation_id','device_id','entity_type','entity_id','command','base_version','payload_version','created_at','payload']::text[]), false)
    OR pg_catalog.jsonb_typeof(p_operation -> 'payload') IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'A sync operation has an invalid shape.' USING ERRCODE = '22023';
  END IF;
  v_op := (p_operation ->> 'operation_id')::uuid;
  v_device := (p_operation ->> 'device_id')::uuid;
  v_entity := (p_operation ->> 'entity_id')::uuid;
  v_command := p_operation ->> 'command';
  v_base := (p_operation ->> 'base_version')::bigint;
  v_payload := p_operation -> 'payload';
  v_created := (p_operation ->> 'created_at')::timestamptz;
  v_domain := CASE v_kind WHEN 'weight_goal' THEN 'weight_goals' ELSE 'private_preferences' END;
  IF NOT coalesce(private.saker_sync_is_uuid_v7(v_op), false) OR NOT coalesce(private.saker_sync_is_uuid_v7(v_device), false)
    OR v_base NOT BETWEEN 0 AND 9007199254740991 OR (p_operation ->> 'payload_version')::numeric <> 1 THEN
    RAISE EXCEPTION 'A sync operation has invalid scalar values.' USING ERRCODE = '22023';
  END IF;
  IF NOT ((v_kind = 'weight_goal' AND v_command IN ('upsert_weight_goal', 'delete_weight_goal'))
    OR (v_kind = 'private_preference' AND v_command = 'upsert_private_preference')) THEN
    RAISE EXCEPTION 'command is not valid for entity_type.' USING ERRCODE = '22023';
  END IF;
  -- Structural payload mistakes are request-level errors (same as Weight).
  IF v_command = 'delete_weight_goal' THEN
    IF v_payload <> '{}'::jsonb THEN RAISE EXCEPTION 'Weight goal delete payload must be empty.' USING ERRCODE = '22023'; END IF;
  ELSIF v_command = 'upsert_weight_goal' THEN
    IF NOT coalesce(private.saker_sync_has_exact_keys(v_payload, ARRAY['target_weight_kg','start_weight_kg','start_date','target_date','weekly_rate_kg','active','weigh_in_weekday','mode']::text[]), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'target_weight_kg') <> 'number'
      OR pg_catalog.jsonb_typeof(v_payload -> 'start_weight_kg') NOT IN ('number', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'start_date') <> 'string'
      OR pg_catalog.jsonb_typeof(v_payload -> 'target_date') NOT IN ('string', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'weekly_rate_kg') NOT IN ('number', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'active') <> 'boolean'
      OR pg_catalog.jsonb_typeof(v_payload -> 'weigh_in_weekday') NOT IN ('number', 'null')
      OR pg_catalog.jsonb_typeof(v_payload -> 'mode') <> 'string' THEN
      RAISE EXCEPTION 'Weight goal payload has an invalid shape.' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF NOT coalesce(private.saker_sync_has_exact_keys(v_payload, ARRAY['key','value','updated_at']::text[]), false)
      OR pg_catalog.jsonb_typeof(v_payload -> 'key') <> 'string'
      OR pg_catalog.jsonb_typeof(v_payload -> 'updated_at') <> 'string'
      OR NOT coalesce(private.saker_sync_is_offset_timestamp(v_payload ->> 'updated_at'), false) THEN
      RAISE EXCEPTION 'Private preference payload has an invalid shape.' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF p_user_id IS DISTINCT FROM private.saker_sync_require_caller() THEN
    RAISE EXCEPTION 'Sync caller mismatch.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.saker_sync_require_device(p_user_id, v_device, p_client_version);
  v_digest := private.saker_sync_token_digest(p_operation::text);
  SELECT receipt.* INTO v_prior FROM private.sync_receipts AS receipt
  WHERE receipt.user_id = p_user_id AND receipt.operation_id = v_op FOR UPDATE;
  IF FOUND THEN
    IF v_prior.request_digest <> v_digest THEN
      RETURN private.saker_sync_rejected_result(v_op, 'operation_id_reused', 'The operation ID was already used for different input.');
    END IF;
    IF v_prior.operation_result ->> 'operation_status' = 'applied' THEN
      RETURN v_prior.operation_result || pg_catalog.jsonb_build_object('operation_status', 'duplicate');
    END IF;
    RETURN v_prior.operation_result;
  END IF;
  IF v_created > p_server_time + interval '5 minutes' THEN
    v_result := private.saker_sync_rejected_result(v_op, 'operation_created_in_future', 'The operation timestamp is too far in the future.');
  ELSIF v_created < p_server_time - interval '365 days' THEN
    v_result := private.saker_sync_rejected_result(v_op, 'operation_receipt_expired', 'The operation is outside the idempotency-retention window.');
  ELSIF v_command = 'upsert_weight_goal' AND NOT private.saker_sync_weight_goal_valid(v_payload) THEN
    v_result := private.saker_sync_rejected_result(v_op, 'invalid_weight_goal', 'The weight goal values are out of range.');
  ELSIF v_command = 'upsert_private_preference' AND v_payload ->> 'key' !~ '^[a-z0-9_.-]{1,64}$' THEN
    v_result := private.saker_sync_rejected_result(v_op, 'invalid_preference_key', 'Preference keys use 1 through 64 of a-z, 0-9, _ . -.');
  END IF;
  IF v_result IS NULL THEN
    SELECT entity.* INTO v_current FROM private.sync_entities AS entity
    WHERE entity.user_id = p_user_id AND entity.domain = v_domain AND entity.entity_id = v_entity FOR UPDATE;
    v_exists := FOUND;
    IF v_exists AND v_current.entity_type IS DISTINCT FROM v_kind THEN
      v_result := private.saker_sync_rejected_result(v_op, 'invalid_entity_id', 'The entity ID belongs to another entity type.');
    ELSIF v_command = 'delete_weight_goal' THEN
      IF NOT v_exists OR v_current.change_type = 'delete' OR v_current.server_version <> v_base THEN
        v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
      ELSE
        PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, v_current.server_version + 1, 'delete', NULL, p_server_time, false);
      END IF;
    ELSIF NOT v_exists THEN
      IF v_base <> 0 THEN
        v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
      ELSIF NOT private.saker_sync_is_uuid_v7(v_entity) THEN
        v_result := private.saker_sync_rejected_result(v_op, 'invalid_entity_id', 'New synchronized entities require a UUIDv7 identity.');
      ELSIF v_kind = 'private_preference' AND EXISTS (
        SELECT 1 FROM private.sync_entities AS other
        WHERE other.user_id = p_user_id AND other.domain = v_domain AND other.change_type = 'upsert' AND other.record ->> 'key' = v_payload ->> 'key') THEN
        v_result := private.saker_sync_rejected_result(v_op, 'duplicate_preference_key', 'Another preference entity already owns this key.');
      ELSE
        v_record := v_payload || CASE WHEN v_kind = 'weight_goal'
          THEN pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'sync_id', v_entity, 'server_version', 1, 'created_at', p_server_time, 'updated_at', p_server_time)
          ELSE pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'server_version', 1, 'created_at', p_server_time) END;
        PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, 1, 'upsert', v_record, p_server_time, true);
      END IF;
    ELSIF v_current.change_type = 'delete' THEN
      v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
    ELSE
      IF v_kind = 'private_preference' THEN
        IF v_current.record ->> 'key' IS DISTINCT FROM v_payload ->> 'key' THEN
          v_result := private.saker_sync_rejected_result(v_op, 'preference_key_immutable', 'A preference entity cannot change its key.');
        END IF;
        -- Last writer wins by client updated_at; equal or older stays a review conflict.
        v_newer := (v_payload ->> 'updated_at')::timestamptz > (v_current.record ->> 'updated_at')::timestamptz;
      END IF;
      IF v_result IS NULL AND v_current.server_version <> v_base AND NOT v_newer THEN
        v_result := private.saker_sync_conflict_result(p_user_id, v_op, v_domain, v_kind, v_entity, v_base);
      ELSIF v_result IS NULL THEN
        v_version := v_current.server_version + 1;
        v_record := v_payload || CASE WHEN v_kind = 'weight_goal'
          THEN pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'sync_id', v_entity, 'server_version', v_version, 'created_at', v_current.record -> 'created_at', 'updated_at', p_server_time)
          ELSE pg_catalog.jsonb_build_object('id', v_entity, 'entity_id', v_entity, 'server_version', v_version, 'created_at', v_current.record -> 'created_at') END;
        PERFORM private.saker_sync_record_change(p_user_id, v_domain, v_kind, v_entity, v_version, 'upsert', v_record, p_server_time, false);
      END IF;
    END IF;
  END IF;
  IF v_result IS NULL THEN
    SELECT entity.* INTO v_current FROM private.sync_entities AS entity
    WHERE entity.user_id = p_user_id AND entity.domain = v_domain AND entity.entity_id = v_entity;
    v_result := pg_catalog.jsonb_build_object('operation_id', v_op, 'operation_status', 'applied',
      'server_version', v_current.server_version, 'server_record', coalesce(v_current.record, '{}'::jsonb));
  END IF;
  PERFORM private.saker_sync_store_receipt(p_user_id, v_op, v_device, p_request_id, v_digest, v_domain, v_kind, v_entity, v_command, v_result, p_server_time);
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION private.saker_sync_is_plain_date(jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_weight_goal_valid(jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.saker_sync_apply_operation(uuid,uuid,bigint,jsonb,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
-- Capture reconciliation for the merged graph. Both lineages install
-- legacy-write capture on the same public tables and share the private sync
-- stream tables:
--  * weight and water capture is the common P5 foundation, used by both;
--  * the released line's workout capture writes its own 'workout' stream,
--    which the retained semantic reads and Connect AI consume, beside the
--    self-host 'workouts' stream;
--  * the released line's planner capture owns the Connect AI write context,
--    and both lineages key the shared 'planner' stream by the same identities,
--    so it becomes the single writer below and carries both projections
--    ('data' for the released readers, 'legacy_id' and 'snapshot' for the
--    self-host client); the self-host planner capture delegates to it;
--  * the released line's nutrition capture stays (its immediate triggers keep
--    the released readers current within a transaction and its write context
--    serves the released nutrition operations) but delegates every stream write
--    to the self-host nutrition capture below, which is the single writer of the
--    shared 'nutrition' stream and carries the released 'data' projection; the
--    released line keys preferences by owner, the self-host stream by sync
--    identity, and the delegate maps between them.
CREATE OR REPLACE FUNCTION private.saker_nutrition_capture(p_user uuid,p_type text,p_id uuid,p_force boolean DEFAULT false)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE v_sync uuid; v_legacy text; v_table text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user) THEN RETURN NULL; END IF;
  UPDATE private.nutrition_sync_write_context SET touched=touched||jsonb_build_array(
    jsonb_build_object('entity_type',p_type,'entity_id',p_id))
    WHERE transaction_id=pg_current_xact_id() AND user_id=p_user;
  IF FOUND THEN RETURN NULL; END IF;
  v_table:=private.saker_sync_nutrition_table(p_type);
  IF p_type='nutrition_preferences' THEN
    v_legacy:=p_id::text;
    SELECT r.sync_id INTO v_sync FROM public.nutrition_goal_preferences r WHERE r.user_id=p_user AND r.user_id=p_id;
    IF v_sync IS NULL THEN
      SELECT m.entity_id INTO v_sync FROM private.nutrition_sync_payloads m WHERE m.user_id=p_user AND m.entity_type=p_type AND m.legacy_id=v_legacy;
    END IF;
  ELSIF p_type='fasting_session' THEN
    v_sync:=p_id; v_legacy:=p_id::text;
  ELSE
    v_sync:=p_id;
    EXECUTE format('SELECT r.id::text FROM public.%I r WHERE r.user_id=$1 AND r.sync_id=$2',v_table) INTO v_legacy USING p_user,p_id;
    IF v_legacy IS NULL THEN
      SELECT m.legacy_id INTO v_legacy FROM private.nutrition_sync_payloads m WHERE m.user_id=p_user AND m.entity_type=p_type AND m.entity_id=p_id;
    END IF;
  END IF;
  -- Never captured and already gone: nothing to tombstone.
  IF v_sync IS NULL OR v_legacy IS NULL THEN RETURN NULL; END IF;
  PERFORM private.saker_sync_capture_nutrition(p_user,p_type,v_sync,v_legacy,p_force);
  RETURN NULL;
END;
$function$;
CREATE OR REPLACE FUNCTION private.saker_planner_capture(p_user uuid,p_type text,p_id uuid,p_force boolean DEFAULT false)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE head private.sync_entities%ROWTYPE; data jsonb; canonical jsonb; next_version bigint; legacy text; snapshot jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_user) THEN RETURN NULL; END IF;
  UPDATE private.planner_sync_write_context SET touched=touched||jsonb_build_array(
    jsonb_build_object('entity_type',p_type,'entity_id',p_id))
    WHERE transaction_id=pg_current_xact_id() AND user_id=p_user;
  IF FOUND THEN RETURN NULL; END IF;
  INSERT INTO private.sync_streams(user_id,domain) VALUES(p_user,'planner') ON CONFLICT(user_id,domain) DO NOTHING;
  PERFORM 1 FROM private.sync_streams WHERE user_id=p_user AND domain='planner' FOR UPDATE;
  SELECT * INTO head FROM private.sync_entities WHERE user_id=p_user AND domain='planner' AND entity_id=p_id;
  IF FOUND AND head.entity_type<>p_type THEN RAISE EXCEPTION 'Planner UUID already assigned.' USING ERRCODE='23505'; END IF;
  data:=private.saker_planner_canonical(p_user,p_type,p_id);
  IF data IS NULL AND (head.entity_id IS NULL OR head.change_type='delete') THEN RETURN NULL; END IF;
  IF data IS NOT NULL AND head.change_type='delete' THEN
    RAISE EXCEPTION 'A deleted planner identity cannot be recreated.' USING ERRCODE='23505';
  END IF;
  IF data IS NOT NULL THEN
    legacy:=CASE p_type
      WHEN 'training_program' THEN (SELECT p.id::text FROM public.training_programs p WHERE p.user_id=p_user AND p.sync_id=p_id)
      WHEN 'planned_workout' THEN (SELECT p.id::text FROM public.planned_workouts p WHERE p.user_id=p_user AND p.sync_id=p_id)
      WHEN 'planned_recovery' THEN (SELECT p.id::text FROM public.planned_recovery_sessions p WHERE p.user_id=p_user AND p.sync_id=p_id)
      WHEN 'recovery_session' THEN p_id::text END;
    IF legacy IS NULL THEN RAISE EXCEPTION 'Planner legacy identity is unavailable.' USING ERRCODE='55000'; END IF;
    snapshot:=private.saker_sync_planner_snapshot(p_user,p_type,legacy);
    IF snapshot IS NULL THEN RAISE EXCEPTION 'Planner snapshot is unavailable.' USING ERRCODE='55000'; END IF;
  END IF;
  IF NOT p_force AND data IS NOT NULL AND head.change_type='upsert' AND head.record->'data'=data AND head.record->'snapshot'=snapshot THEN RETURN NULL; END IF;
  next_version:=coalesce(head.server_version,0)+1;
  IF data IS NOT NULL THEN
    PERFORM private.saker_planner_validate_canonical(p_type,p_id,data);
    canonical:=jsonb_build_object('sync_id',p_id,'server_version',next_version,'payload_version',1,'entity_type',p_type,'data',data,
      'legacy_id',CASE WHEN p_type='recovery_session' THEN to_jsonb(legacy) ELSE to_jsonb(legacy::bigint) END,'snapshot',snapshot);
    IF octet_length(canonical::text)+512>786432 THEN
      RAISE EXCEPTION 'Planner aggregate exceeds the sync response limit.' USING ERRCODE='22023';
    END IF;
  END IF;
  RETURN private.saker_sync_record_change(p_user,'planner',p_type,p_id,next_version,
    CASE WHEN data IS NULL THEN 'delete' ELSE 'upsert' END,canonical,clock_timestamp(),head.entity_id IS NULL);
END;
$function$;
CREATE OR REPLACE FUNCTION private.saker_sync_capture_planner(p_owner uuid,p_type text,p_sync uuid,p_legacy text,p_force boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN
 PERFORM private.saker_planner_capture(p_owner,p_type,p_sync,p_force);
END;
$function$;
CREATE OR REPLACE FUNCTION private.saker_sync_capture_nutrition(p_owner uuid,p_type text,p_sync uuid,p_legacy text,p_force boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
DECLARE canonical jsonb; prior private.sync_entities%ROWTYPE; version bigint; kind text; released jsonb;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM auth.users WHERE id=p_owner) THEN RETURN; END IF;
 INSERT INTO private.sync_streams(user_id,domain) VALUES(p_owner,'nutrition') ON CONFLICT DO NOTHING;
 PERFORM 1 FROM private.sync_streams WHERE user_id=p_owner AND domain='nutrition' FOR UPDATE;
 canonical:=private.saker_sync_nutrition_snapshot(p_owner,p_type,p_legacy);
 IF canonical IS NOT NULL THEN
  released:=private.saker_nutrition_canonical(p_owner,p_type,
   CASE p_type WHEN 'nutrition_preferences' THEN p_owner WHEN 'fasting_session' THEN p_legacy::uuid ELSE p_sync END);
  canonical:=canonical||jsonb_build_object('payload_version',1,'entity_type',p_type,'data',released);
 END IF;
 SELECT * INTO prior FROM private.sync_entities WHERE user_id=p_owner AND domain='nutrition' AND entity_id=p_sync;
 IF FOUND AND prior.entity_type<>p_type THEN RAISE EXCEPTION 'Nutrition identity collision' USING ERRCODE='23505'; END IF;
 IF NOT p_force AND FOUND AND ((canonical IS NULL AND prior.change_type='delete') OR (canonical IS NOT NULL AND prior.change_type='upsert' AND prior.record-'server_version'=canonical)) THEN RETURN; END IF;
 INSERT INTO private.nutrition_sync_payloads(user_id,entity_type,entity_id,legacy_id) VALUES(p_owner,p_type,p_sync,p_legacy) ON CONFLICT(user_id,entity_type,entity_id) DO NOTHING;
 version:=coalesce(prior.server_version,0)+1;
 kind:=CASE WHEN canonical IS NULL THEN 'delete' ELSE 'upsert' END;
 IF canonical IS NOT NULL THEN canonical:=canonical||jsonb_build_object('server_version',version); END IF;
 PERFORM private.saker_sync_record_change(p_owner,'nutrition',p_type,p_sync,version,kind,canonical,clock_timestamp(),prior.server_version IS NULL);
END;
$function$;
-- The released line keys nutrition preferences by owner while the self-host
-- stream keyed them by a random sync identity. One identity serves both from
-- here on: a preferences row's sync_id is its owner id, assigned on insert and
-- immutable; existing rows are re-keyed and the old stream identity tombstoned.
CREATE FUNCTION private.saker_nutrition_preferences_identity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $function$
BEGIN NEW.sync_id:=NEW.user_id; RETURN NEW; END;
$function$;
REVOKE ALL ON FUNCTION private.saker_nutrition_preferences_identity() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER aa_saker_nutrition_preferences_identity BEFORE INSERT ON public.nutrition_goal_preferences FOR EACH ROW EXECUTE FUNCTION private.saker_nutrition_preferences_identity();
ALTER TABLE public.nutrition_goal_preferences DISABLE TRIGGER USER;
UPDATE public.nutrition_goal_preferences SET sync_id=user_id WHERE sync_id IS DISTINCT FROM user_id;
ALTER TABLE public.nutrition_goal_preferences ENABLE TRIGGER USER;
DO $$DECLARE r record;BEGIN
 FOR r IN SELECT e.user_id,e.entity_id,e.server_version FROM private.sync_entities e
  WHERE e.domain='nutrition' AND e.entity_type='nutrition_preferences' AND e.entity_id<>e.user_id AND e.change_type='upsert' LOOP
  PERFORM private.saker_sync_record_change(r.user_id,'nutrition','nutrition_preferences',r.entity_id,r.server_version+1,'delete',NULL,clock_timestamp(),false);
  DELETE FROM private.nutrition_sync_payloads WHERE user_id=r.user_id AND entity_type='nutrition_preferences' AND entity_id=r.entity_id;
  IF EXISTS(SELECT 1 FROM public.nutrition_goal_preferences p WHERE p.user_id=r.user_id) THEN
   PERFORM private.saker_sync_capture_nutrition(r.user_id,'nutrition_preferences',r.user_id,r.user_id::text,true);
  END IF;
 END LOOP;
END $$;
-- Records written before this migration carry one projection only. Re-capture
-- them once so both readers see every current entity; the forced capture
-- advances each revision, which clients reconcile through the ordinary pull.
DO $$DECLARE r record;BEGIN
 FOR r IN SELECT e.user_id,e.entity_type,e.entity_id FROM private.sync_entities e
  WHERE e.domain='planner' AND e.change_type='upsert' AND NOT (e.record ? 'data' AND e.record ? 'snapshot') LOOP
  PERFORM private.saker_planner_capture(r.user_id,r.entity_type,r.entity_id,true);
 END LOOP;
 FOR r IN SELECT e.user_id,e.entity_type,e.entity_id,e.record->>'legacy_id' AS legacy FROM private.sync_entities e
  WHERE e.domain='nutrition' AND e.change_type='upsert' AND e.record ? 'snapshot' AND NOT (e.record ? 'data') LOOP
  PERFORM private.saker_sync_capture_nutrition(r.user_id,r.entity_type,r.entity_id,r.legacy,true);
 END LOOP;
END $$;
NOTIFY pgrst,'reload schema';
COMMIT;
