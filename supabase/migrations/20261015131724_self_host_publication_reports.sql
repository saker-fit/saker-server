-- Local synthetic publication-report intake; no production or federation activation.
BEGIN;
CREATE TABLE private.saker_publication_report_cases (
 report_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 target_owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 publication_owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 post_id uuid NOT NULL,comment_id uuid,
 reason text NOT NULL CHECK(reason IN ('spam','harassment','hate','nudity','violence','self_harm','misinformation','impersonation','other')),
 reporter_note text CHECK(reporter_note IS NULL OR(char_length(reporter_note) BETWEEN 1 AND 1000 AND octet_length(reporter_note)<=4000)),
 evidence jsonb NOT NULL CHECK(jsonb_typeof(evidence)='object' AND octet_length(evidence::text)<=16384),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','under_review','resolved')),
 created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 CHECK(reporter_id<>target_owner_id)
);
CREATE UNIQUE INDEX saker_publication_report_open_post ON private.saker_publication_report_cases(reporter_id,post_id) WHERE comment_id IS NULL AND status IN ('open','under_review');
CREATE UNIQUE INDEX saker_publication_report_open_comment ON private.saker_publication_report_cases(reporter_id,post_id,comment_id) WHERE comment_id IS NOT NULL AND status IN ('open','under_review');
CREATE INDEX saker_publication_report_reporter ON private.saker_publication_report_cases(reporter_id);
CREATE INDEX saker_publication_report_post ON private.saker_publication_report_cases(post_id);
CREATE INDEX saker_publication_report_target_owner ON private.saker_publication_report_cases(target_owner_id);
CREATE INDEX saker_publication_report_publication_owner ON private.saker_publication_report_cases(publication_owner_id);
ALTER TABLE private.saker_publication_report_cases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_report_cases FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
COMMENT ON TABLE private.saker_publication_report_cases IS 'Private operator evidence for explicit visible publication reports. No legacy target IDs/profile hydration or federation broadcast. Evidence is purged for reporter, target author or publication owner deletion; withdrawal alone does not erase operator evidence. Intake does not establish operator triage or takedown acceptance.';

CREATE TABLE private.saker_publication_report_requests (
 owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 request_id uuid NOT NULL,request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[0-9a-f]{64}$'),
 report_id uuid NOT NULL,post_id uuid NOT NULL,comment_id uuid,
 status_snapshot text NOT NULL CHECK(status_snapshot IN ('open','under_review','resolved')),
 created boolean NOT NULL,
 submitted_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 PRIMARY KEY(owner_id,request_id)
 -- No target/case FK: a surviving reporter may replay their own body-free ACK
 -- after target deletion without retaining purged note/evidence or its author ID.
);
CREATE INDEX saker_publication_report_request_rate ON private.saker_publication_report_requests(owner_id,submitted_at DESC) WHERE created;
ALTER TABLE private.saker_publication_report_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_report_requests FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
COMMENT ON TABLE private.saker_publication_report_requests IS 'Bounded immutable owner/request digests and frozen body-free acknowledgments. Aliases for an existing open case never overwrite reason/note or consume a new-report rate slot. No evidence, notes, profile fields, target Auth UUID or media URLs.';

CREATE FUNCTION private.saker_publication_report_receipt(p_owner uuid,p_request uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('publication_report_version',1,'request_id',r.request_id,'report_id',r.report_id,'post_id',r.post_id,'comment_id',r.comment_id,'status',r.status_snapshot,'created',r.created,'already_reported',NOT r.created,'submitted_at',to_char(r.submitted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 FROM private.saker_publication_report_requests r WHERE r.owner_id=p_owner AND r.request_id=p_request;
$$;
CREATE FUNCTION public.saker_publication_report(p_owner uuid,p_session uuid,p_post uuid,p_request uuid,p_reason text,p_note text DEFAULT NULL,p_comment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE prior private.saker_publication_report_requests;existing private.saker_publication_report_cases;
 publication private.saker_publication_operations;target private.saker_publication_comments;
 digest text;target_owner uuid;publication_owner uuid;visible jsonb;evidence jsonb;report uuid;made boolean:=false;status_snapshot text;instant timestamptz;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_reason IS NULL OR p_reason NOT IN ('spam','harassment','hate','nudity','violence','self_harm','misinformation','impersonation','other') OR(p_note IS NOT NULL AND(char_length(p_note) NOT BETWEEN 1 AND 1000 OR octet_length(p_note)>4000 OR p_note<>btrim(p_note,E' \t\r\n') OR translate(p_note,E'\t\n\r','') ~ '[[:cntrl:]]' OR p_note ~ U&'[\007F-\009F\202A-\202E\2066-\2069]')) THEN RAISE EXCEPTION 'Invalid publication report' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',1,'kind','report','post_id',p_post,'comment_id',p_comment,'reason',p_reason,'note',p_note)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Report request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_report_receipt(p_owner,p_request);
 END IF;
 -- No actor allocation and no Auth UPDATE lock: reciprocal reports must not
 -- upgrade locks on each other's accounts. Hash collision only serializes work.
 PERFORM pg_advisory_xact_lock(hashtextextended('saker-publication-report:'||p_owner::text,0));
 SELECT * INTO prior FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Report request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_report_receipt(p_owner,p_request);
 END IF;
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF(SELECT count(*) FROM private.saker_publication_report_requests WHERE owner_id=p_owner)>=32768 THEN RAISE EXCEPTION 'Report request quota exceeded' USING ERRCODE='54000';END IF;
 SELECT * INTO existing FROM private.saker_publication_report_cases WHERE reporter_id=p_owner AND post_id=p_post AND comment_id IS NOT DISTINCT FROM p_comment AND status IN ('open','under_review');
 IF FOUND THEN target_owner:=existing.target_owner_id;publication_owner:=existing.publication_owner_id;
 ELSE
  SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post;
  IF NOT FOUND THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
  publication_owner:=publication.owner_id;
  IF p_comment IS NULL THEN target_owner:=publication_owner;
  ELSE
   SELECT * INTO target FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment;
   IF NOT FOUND THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
   target_owner:=target.author_id;
  END IF;
 END IF;
 PERFORM 1 FROM auth.users WHERE id IN(p_owner,target_owner,publication_owner) ORDER BY id FOR SHARE;
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 -- Lock publication/comment before case rows even for an old duplicate.
 -- Current visibility is not required for that existing private relationship.
 -- UPDATE serializes the retained per-post case bound across reporters.
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 IF p_comment IS NOT NULL THEN PERFORM 1 FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment FOR SHARE;END IF;
 -- Existing own open cases allow a duplicate acknowledgment after revocation,
 -- without recopying evidence, changing the note or revealing new target data.
 SELECT * INTO existing FROM private.saker_publication_report_cases WHERE reporter_id=p_owner AND post_id=p_post AND comment_id IS NOT DISTINCT FROM p_comment AND status IN ('open','under_review') FOR UPDATE;
 IF FOUND THEN
  IF existing.target_owner_id<>target_owner OR existing.publication_owner_id<>publication_owner THEN RAISE EXCEPTION 'Report target conflict' USING ERRCODE='23505';END IF;
  report:=existing.report_id;status_snapshot:=existing.status;
 ELSE
  SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
  IF NOT FOUND OR publication.owner_id<>publication_owner OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
  IF p_comment IS NULL THEN
   IF target_owner<>publication.owner_id THEN RAISE EXCEPTION 'Report target conflict' USING ERRCODE='23505';END IF;
   visible:=private.saker_publication_view(publication.owner_id,publication.operation_id);
   evidence:=jsonb_build_object('evidence_version',1,'kind','post','post_id',p_post,'actor_id',visible->'actor_id','publication_revision',visible->'publication_revision','projection_kind',visible#>>'{projection,kind}','caption_excerpt',left(COALESCE(visible->>'caption',''),280),'media',visible->'media');
  ELSE
   SELECT * INTO target FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment FOR SHARE;
   IF NOT FOUND OR target.author_id<>target_owner OR target.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
   visible:=private.saker_publication_comment_view(p_owner,p_post,p_comment);
   evidence:=jsonb_build_object('evidence_version',1,'kind','comment','post_id',p_post,'comment_id',p_comment,'actor_id',visible->'actor_id','parent_comment_id',visible->'parent_comment_id','comment_read_version',visible->'comment_read_version','comment_state',visible->'state','body_excerpt',left(COALESCE(visible->>'body',''),280));
  END IF;
  IF visible IS NULL THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
  IF target_owner=p_owner THEN RAISE EXCEPTION 'Cannot report own publication content' USING ERRCODE='42501';END IF;
  evidence:=evidence||jsonb_build_object('visible_sha256',encode(extensions.digest(convert_to(visible::text,'UTF8'),'sha256'),'hex'));
  instant:=clock_timestamp();
  -- Count retained new-report receipts, including purged evidence, not aliases.
  IF(SELECT count(*) FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND created AND submitted_at>=instant-interval '1 day')>=20 OR(SELECT count(*) FROM private.saker_publication_report_requests WHERE owner_id=p_owner AND created AND submitted_at>=instant-interval '10 minutes')>=5 THEN RAISE EXCEPTION 'Report rate limit exceeded' USING ERRCODE='54000';END IF;
  IF(SELECT count(*) FROM private.saker_publication_report_cases WHERE reporter_id=p_owner)>=4096 OR(SELECT count(*) FROM private.saker_publication_report_cases WHERE post_id=p_post)>=8192 THEN RAISE EXCEPTION 'Report case quota exceeded' USING ERRCODE='54000';END IF;
  INSERT INTO private.saker_publication_report_cases(reporter_id,target_owner_id,publication_owner_id,post_id,comment_id,reason,reporter_note,evidence)VALUES(p_owner,target_owner,publication_owner,p_post,p_comment,p_reason,p_note,evidence)RETURNING report_id INTO report;
  made:=true;status_snapshot:='open';
 END IF;
 INSERT INTO private.saker_publication_report_requests(owner_id,request_id,request_sha256,report_id,post_id,comment_id,status_snapshot,created)VALUES(p_owner,p_request,digest,report,p_post,p_comment,status_snapshot,made);
 RETURN private.saker_publication_report_receipt(p_owner,p_request);
END $$;

CREATE FUNCTION private.saker_publication_purge_reports(p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 DELETE FROM private.saker_publication_report_cases WHERE reporter_id=p_user OR target_owner_id=p_user OR publication_owner_id=p_user;
 DELETE FROM private.saker_publication_report_requests WHERE owner_id=p_user;
END $$;
-- Preserve existing service-role wrapper signature, Auth-before-content lock
-- order, private v90 cleanup core, return shape and idempotent missing-account case.
CREATE OR REPLACE FUNCTION public.delete_account_owned_data(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM auth.users AS account WHERE account.id=p_user_id FOR UPDATE;
 PERFORM private.saker_publication_purge_reports(p_user_id);
 RETURN private.saker_sync_delete_account_owned_data_core(p_user_id);
END $$;
ALTER FUNCTION public.delete_account_owned_data(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_account_owned_data(uuid) FROM PUBLIC,anon,authenticated,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.delete_account_owned_data(uuid) TO service_role;
REVOKE ALL ON FUNCTION private.saker_publication_report_receipt(uuid,uuid),private.saker_publication_purge_reports(uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
REVOKE ALL ON FUNCTION public.saker_publication_report(uuid,uuid,uuid,uuid,text,text,uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_report(uuid,uuid,uuid,uuid,text,text,uuid) TO saker_publication_executor;
NOTIFY pgrst,'reload schema';
COMMIT;
