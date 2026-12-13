-- Local synthetic operator report triage; optional API composition only.
-- Capability provisioning/revocation requires trusted database custody.
BEGIN;
CREATE TABLE private.saker_publication_operator_grants (
 operator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 capability text NOT NULL CHECK(capability IN ('reports_read','reports_triage')),
 granted_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 PRIMARY KEY(operator_id,capability)
);
ALTER TABLE private.saker_publication_operator_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_operator_grants FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
COMMENT ON TABLE private.saker_publication_operator_grants IS 'Operator-custody capability grants, never user_metadata, actor identity or request-supplied reviewer authority. This synthetic boundary does not establish production enrollment/MFA policy.';

ALTER TABLE private.saker_publication_report_cases
 ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 1000000),
 ADD COLUMN updated_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 ADD COLUMN resolution text CHECK(resolution IN ('dismissed','no_action')),
 ADD COLUMN last_reviewer_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 ADD COLUMN last_review_request_id uuid,
 ADD CONSTRAINT saker_publication_report_resolution CHECK(resolution IS NULL OR status='resolved');
-- Older resolved cases have unknown resolution; do not invent reviewer/action.
UPDATE private.saker_publication_report_cases SET updated_at=created_at;
CREATE INDEX saker_publication_report_queue ON private.saker_publication_report_cases(status,created_at DESC,report_id DESC);
CREATE INDEX saker_publication_report_last_reviewer ON private.saker_publication_report_cases(last_reviewer_id) WHERE last_reviewer_id IS NOT NULL;

CREATE TABLE private.saker_publication_operator_requests (
 operator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 request_id uuid NOT NULL,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 report_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN ('mark_under_review','dismiss','no_action')),
 result_revision integer NOT NULL CHECK(result_revision BETWEEN 2 AND 1000000),
 result_status text NOT NULL CHECK(result_status IN ('under_review','resolved')),
 result_resolution text CHECK(result_resolution IN ('dismissed','no_action')),
 reviewed_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 PRIMARY KEY(operator_id,request_id),
 CHECK((action='mark_under_review' AND result_status='under_review' AND result_resolution IS NULL)
 OR(action='dismiss' AND result_status='resolved' AND result_resolution IS NOT DISTINCT FROM 'dismissed')
 OR(action='no_action' AND result_status='resolved' AND result_resolution IS NOT DISTINCT FROM 'no_action'))
);
CREATE INDEX saker_publication_operator_request_case ON private.saker_publication_operator_requests(report_id,result_revision);
ALTER TABLE private.saker_publication_operator_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_operator_requests FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
COMMENT ON TABLE private.saker_publication_operator_requests IS 'Restricted body-free immutable operator action audit/ACK. Case IDs deliberately lack a case FK: evidence erasure cannot invent a different outcome on an exact retry. Operator deletion erases its own audit/ACK. No notes, evidence or profile hydration.';
CREATE TABLE private.saker_publication_operator_notes (
 operator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 request_id uuid NOT NULL,
 report_id uuid NOT NULL REFERENCES private.saker_publication_report_cases(report_id) ON DELETE CASCADE,
 review_note text NOT NULL CHECK(char_length(review_note) BETWEEN 1 AND 1000 AND octet_length(review_note)<=4000),
 PRIMARY KEY(operator_id,request_id),
 FOREIGN KEY(operator_id,request_id) REFERENCES private.saker_publication_operator_requests(operator_id,request_id) ON DELETE CASCADE
);
CREATE INDEX saker_publication_operator_note_case ON private.saker_publication_operator_notes(report_id);
ALTER TABLE private.saker_publication_operator_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_operator_notes FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
COMMENT ON TABLE private.saker_publication_operator_notes IS 'Bounded chosen reviewer notes, separate from body-free audit and original report evidence. Case/reporter/target/publication-owner or reviewer erasure removes contentful review notes.';

CREATE FUNCTION private.saker_publication_operator_authorize(p_owner uuid,p_session uuid,p_capability text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_capability IS NULL OR p_capability NOT IN ('reports_read','reports_triage') THEN RAISE EXCEPTION 'Invalid operator capability' USING ERRCODE='22023';END IF;
 PERFORM 1 FROM private.saker_publication_operator_grants WHERE operator_id=p_owner AND capability=p_capability FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Operator capability required' USING ERRCODE='P4003';END IF;
END $$;
CREATE FUNCTION private.saker_publication_operator_receipt(p_owner uuid,p_request uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('operator_version',1,'request_id',r.request_id,'report_id',r.report_id,'revision',r.result_revision,'status',r.result_status,'resolution',r.result_resolution,'action',r.action,'reviewed_at',to_char(r.reviewed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM private.saker_publication_operator_requests r WHERE operator_id=p_owner AND request_id=p_request;
$$;
CREATE FUNCTION private.saker_publication_report_operator_view(p_report uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('operator_version',1,'report_id',c.report_id,'post_id',c.post_id,'comment_id',c.comment_id,'reason',c.reason,'reporter_note',c.reporter_note,'evidence',c.evidence,'status',c.status,'revision',c.revision,'resolution',c.resolution,'created_at',to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'updated_at',to_char(c.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'reviewer_note',n.review_note)
 FROM private.saker_publication_report_cases c LEFT JOIN private.saker_publication_operator_notes n ON n.report_id=c.report_id AND n.operator_id=c.last_reviewer_id AND n.request_id=c.last_review_request_id WHERE c.report_id=p_report;
$$;
CREATE FUNCTION public.saker_publication_report_queue(p_owner uuid,p_session uuid,p_status text DEFAULT 'open',p_limit integer DEFAULT 20,p_before_time timestamptz DEFAULT NULL,p_before_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'reports_read');
 IF p_status IS NULL OR p_status NOT IN ('open','under_review','resolved') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR (p_before_time IS NULL)<>(p_before_id IS NULL) OR(p_before_time IS NOT NULL AND(NOT isfinite(p_before_time) OR p_before_time<>date_trunc('milliseconds',p_before_time))) THEN RAISE EXCEPTION 'Invalid report queue' USING ERRCODE='22023';END IF;
 WITH selected AS (
 SELECT * FROM private.saker_publication_report_cases WHERE status=p_status AND(p_before_id IS NULL OR(created_at,report_id)<(p_before_time,p_before_id)) ORDER BY created_at DESC,report_id DESC LIMIT p_limit+1
 ), numbered AS (
 SELECT *,row_number() OVER(ORDER BY created_at DESC,report_id DESC) AS ordinal FROM selected
 ) SELECT jsonb_build_object('operator_version',1,'status',p_status,'items',COALESCE(jsonb_agg(jsonb_build_object('report_id',report_id,'post_id',post_id,'comment_id',comment_id,'reason',reason,'status',status,'revision',revision,'resolution',resolution,'created_at',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'updated_at',to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY ordinal) FILTER(WHERE ordinal<=p_limit),'[]'::jsonb),'next_before',CASE WHEN count(*)>p_limit THEN(jsonb_agg(jsonb_build_object('created_at',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'report_id',report_id) ORDER BY ordinal)->(p_limit-1)) ELSE NULL END) INTO result FROM numbered;
 RETURN result;
END $$;
CREATE FUNCTION public.saker_publication_report_detail(p_owner uuid,p_session uuid,p_report uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'reports_read');
 IF p_report IS NULL THEN RAISE EXCEPTION 'Invalid report identity' USING ERRCODE='22023';END IF;
 result:=private.saker_publication_report_operator_view(p_report);
 IF result IS NULL THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 RETURN result;
END $$;
CREATE FUNCTION public.saker_publication_report_triage(p_owner uuid,p_session uuid,p_report uuid,p_request uuid,p_expected_revision integer,p_action text,p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE digest text;prior private.saker_publication_operator_requests;hint private.saker_publication_report_cases;current_case private.saker_publication_report_cases;instant timestamptz;next_status text;next_resolution text;
BEGIN
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'reports_read');
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'reports_triage');
 IF p_report IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_expected_revision IS NULL OR p_expected_revision NOT BETWEEN 1 AND 999999 OR p_action IS NULL OR p_action NOT IN ('mark_under_review','dismiss','no_action') OR(p_note IS NOT NULL AND(char_length(p_note) NOT BETWEEN 1 AND 1000 OR octet_length(p_note)>4000 OR p_note<>btrim(p_note,E' \t\r\n') OR translate(p_note,E'\t\n\r','') ~ '[[:cntrl:]]' OR p_note ~ U&'[\007F-\009F\202A-\202E\2066-\2069]')) THEN RAISE EXCEPTION 'Invalid report triage' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',1,'report_id',p_report,'request_id',p_request,'expected_revision',p_expected_revision,'action',p_action,'note',p_note)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_operator_requests WHERE operator_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Operator request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_operator_receipt(p_owner,p_request);
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('saker-publication-operator:'||p_owner::text,0));
 SELECT * INTO prior FROM private.saker_publication_operator_requests WHERE operator_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Operator request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_operator_receipt(p_owner,p_request);
 END IF;
 IF(SELECT count(*) FROM private.saker_publication_operator_requests WHERE operator_id=p_owner)>=32768 THEN RAISE EXCEPTION 'Operator request quota exceeded' USING ERRCODE='54000';END IF;
 SELECT * INTO hint FROM private.saker_publication_report_cases WHERE report_id=p_report;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 -- Every involved Auth row precedes the case UPDATE lock, matching report intake
 -- and account deletion; no publication, evidence or private fitness write occurs.
 PERFORM id FROM auth.users WHERE id=ANY(ARRAY[p_owner,hint.reporter_id,hint.target_owner_id,hint.publication_owner_id]) ORDER BY id FOR SHARE;
 SELECT * INTO current_case FROM private.saker_publication_report_cases WHERE report_id=p_report FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 IF(current_case.reporter_id,current_case.target_owner_id,current_case.publication_owner_id,current_case.post_id,current_case.comment_id) IS DISTINCT FROM(hint.reporter_id,hint.target_owner_id,hint.publication_owner_id,hint.post_id,hint.comment_id) OR current_case.revision<>p_expected_revision THEN RAISE EXCEPTION 'Report revision changed' USING ERRCODE='P4001';END IF;
 IF current_case.status='resolved' OR(p_action='mark_under_review' AND current_case.status<>'open') THEN RAISE EXCEPTION 'Report transition refused' USING ERRCODE='P4001';END IF;
 instant:=date_trunc('milliseconds',clock_timestamp());
 next_status:=CASE WHEN p_action='mark_under_review' THEN 'under_review' ELSE 'resolved' END;
 next_resolution:=CASE p_action WHEN 'dismiss' THEN 'dismissed' WHEN 'no_action' THEN 'no_action' ELSE NULL END;
 INSERT INTO private.saker_publication_operator_requests(operator_id,request_id,request_sha256,report_id,action,result_revision,result_status,result_resolution,reviewed_at)VALUES(p_owner,p_request,digest,p_report,p_action,current_case.revision+1,next_status,next_resolution,instant);
 IF p_note IS NOT NULL THEN INSERT INTO private.saker_publication_operator_notes(operator_id,request_id,report_id,review_note)VALUES(p_owner,p_request,p_report,p_note);END IF;
 UPDATE private.saker_publication_report_cases SET status=next_status,resolution=next_resolution,revision=revision+1,updated_at=instant,last_reviewer_id=p_owner,last_review_request_id=p_request WHERE report_id=p_report;
 RETURN private.saker_publication_operator_receipt(p_owner,p_request);
END $$;

CREATE OR REPLACE FUNCTION private.saker_publication_purge_reports(p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 -- Auth lock first prevents an admitted operator/report command racing cleanup.
 PERFORM 1 FROM auth.users WHERE id=p_user FOR UPDATE;
 DELETE FROM private.saker_publication_operator_grants WHERE operator_id=p_user;
 UPDATE private.saker_publication_report_cases SET last_reviewer_id=NULL,last_review_request_id=NULL WHERE last_reviewer_id=p_user;
 DELETE FROM private.saker_publication_operator_notes WHERE operator_id=p_user;
 DELETE FROM private.saker_publication_operator_requests WHERE operator_id=p_user;
 DELETE FROM private.saker_publication_report_cases WHERE reporter_id=p_user OR target_owner_id=p_user OR publication_owner_id=p_user;
 DELETE FROM private.saker_publication_report_requests WHERE owner_id=p_user;
END $$;
REVOKE ALL ON FUNCTION private.saker_publication_operator_authorize(uuid,uuid,text),private.saker_publication_operator_receipt(uuid,uuid),private.saker_publication_report_operator_view(uuid),private.saker_publication_purge_reports(uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
REVOKE ALL ON FUNCTION public.saker_publication_report_queue(uuid,uuid,text,integer,timestamptz,uuid),public.saker_publication_report_detail(uuid,uuid,uuid),public.saker_publication_report_triage(uuid,uuid,uuid,uuid,integer,text,text) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_report_queue(uuid,uuid,text,integer,timestamptz,uuid),public.saker_publication_report_detail(uuid,uuid,uuid),public.saker_publication_report_triage(uuid,uuid,uuid,uuid,integer,text,text) TO saker_publication_executor;
COMMENT ON FUNCTION public.saker_publication_report_triage(uuid,uuid,uuid,uuid,integer,text,text) IS 'Private capability-checked CAS triage only. Frozen report intake ACKs/evidence and all publication/withdrawal/comment/reaction bytes remain unchanged. This function does not implement takedown or grant moderator identity from caller content.';
NOTIFY pgrst,'reload schema';
COMMIT;
