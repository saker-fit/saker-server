-- Local synthetic forward: reversible capability-checked operator moderation.
-- Owner consent, immutable original ACKs and deletion/withdrawal are independent.
BEGIN;
ALTER TABLE private.saker_publication_operations
 ADD COLUMN moderation_state text NOT NULL DEFAULT 'visible' CHECK(moderation_state IN('visible','hidden')),
 ADD COLUMN moderation_revision integer NOT NULL DEFAULT 1 CHECK(moderation_revision BETWEEN 1 AND 1000000);
ALTER TABLE private.saker_publication_comments
 ADD COLUMN moderation_revision integer NOT NULL DEFAULT 1 CHECK(moderation_revision BETWEEN 1 AND 1000000);
ALTER TABLE private.saker_publication_operator_grants DROP CONSTRAINT saker_publication_operator_grants_capability_check;
ALTER TABLE private.saker_publication_operator_grants ADD CONSTRAINT saker_publication_operator_grants_capability_check CHECK(capability IN('reports_read','reports_triage','publications_moderate'));
CREATE TABLE private.saker_publication_moderation_requests(
 operator_id uuid NOT NULL REFERENCES auth.users(id)ON DELETE CASCADE,
 request_id uuid NOT NULL,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 report_id uuid NOT NULL,
 report_revision integer NOT NULL CHECK(report_revision BETWEEN 1 AND 1000000),
 post_id uuid NOT NULL,
 comment_id uuid,
 action text NOT NULL CHECK(action IN('hide','restore')),
 result_revision integer NOT NULL CHECK(result_revision BETWEEN 2 AND 1000000),
 result_state text NOT NULL CHECK(result_state IN('visible','hidden')),
 moderated_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 PRIMARY KEY(operator_id,request_id),
 CHECK((action='hide' AND result_state='hidden')OR(action='restore' AND result_state='visible'))
);
CREATE INDEX saker_publication_moderation_case ON private.saker_publication_moderation_requests(report_id,result_revision);
CREATE TABLE private.saker_publication_moderation_notes(
 operator_id uuid NOT NULL REFERENCES auth.users(id)ON DELETE CASCADE,
 request_id uuid NOT NULL,
 report_id uuid NOT NULL REFERENCES private.saker_publication_report_cases(report_id)ON DELETE CASCADE,
 review_note text NOT NULL CHECK(char_length(review_note)BETWEEN 1 AND 1000 AND octet_length(review_note)<=4000),
 PRIMARY KEY(operator_id,request_id),
 FOREIGN KEY(operator_id,request_id)REFERENCES private.saker_publication_moderation_requests(operator_id,request_id)ON DELETE CASCADE
);
CREATE INDEX saker_publication_moderation_note_case ON private.saker_publication_moderation_notes(report_id);
ALTER TABLE private.saker_publication_moderation_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.saker_publication_moderation_notes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_moderation_requests,private.saker_publication_moderation_notes FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
COMMENT ON TABLE private.saker_publication_moderation_requests IS 'Body-free immutable original moderation ACKs. No target FK: account/target erasure preserves an exact own outcome without preserving chosen notes/evidence. Reviewer deletion removes own audit.';
COMMENT ON COLUMN private.saker_publication_operations.moderation_state IS 'Reversible operator gate, separate from monotone owner withdrawal and original consent receipt. Hiding suppresses all fresh recipient use; restoration cannot clear owner withdrawal/deletion.';

CREATE OR REPLACE FUNCTION private.saker_publication_operator_authorize(p_owner uuid,p_session uuid,p_capability text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_capability IS NULL OR p_capability NOT IN ('reports_read','reports_triage','publications_moderate') THEN RAISE EXCEPTION 'Invalid operator capability' USING ERRCODE='22023';END IF;
 PERFORM 1 FROM private.saker_publication_operator_grants WHERE operator_id=p_owner AND capability=p_capability FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Operator capability required' USING ERRCODE='P4003';END IF;
END $$;
CREATE OR REPLACE FUNCTION private.saker_publication_purge_reports(p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 -- Auth lock first prevents an admitted operator/report command racing cleanup.
 PERFORM 1 FROM auth.users WHERE id=p_user FOR UPDATE;
 DELETE FROM private.saker_publication_operator_grants WHERE operator_id=p_user;
 DELETE FROM private.saker_publication_moderation_notes WHERE operator_id=p_user;
 DELETE FROM private.saker_publication_moderation_requests WHERE operator_id=p_user;
 UPDATE private.saker_publication_report_cases SET last_reviewer_id=NULL,last_review_request_id=NULL WHERE last_reviewer_id=p_user;
 DELETE FROM private.saker_publication_operator_notes WHERE operator_id=p_user;
 DELETE FROM private.saker_publication_operator_requests WHERE operator_id=p_user;
 DELETE FROM private.saker_publication_report_cases WHERE reporter_id=p_user OR target_owner_id=p_user OR publication_owner_id=p_user;
 DELETE FROM private.saker_publication_report_requests WHERE owner_id=p_user;
END $$;
CREATE OR REPLACE FUNCTION public.saker_routine_templates(p_owner uuid,p_session uuid,p_actor uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb; boundary_time timestamptz; boundary_id uuid;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_actor IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid template request' USING ERRCODE='22023';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT o.published_at,o.post_id INTO boundary_time,boundary_id
    FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
    WHERE a.actor_id=p_actor AND o.post_id=p_before AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible'
      AND o.consent_revision=1 AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
      AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience);
    IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
  END IF;
  SELECT COALESCE(jsonb_agg(item ORDER BY published_at DESC,post_id DESC),'[]'::jsonb) INTO result
  FROM (
    SELECT o.published_at,o.post_id,jsonb_strip_nulls(jsonb_build_object(
      'template_read_version',1,'actor_id',a.actor_id,'post_id',o.post_id,
      'publication_revision',o.consent_revision,
      'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'audience',o.audience,'title',o.review_json::jsonb->'projection'->'title',
      'exercise_count',jsonb_array_length(o.review_json::jsonb->'projection'->'exercises'))) AS item
    FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
    WHERE a.actor_id=p_actor AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
      AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
      AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience)
      AND (p_before IS NULL OR (o.published_at,o.post_id)<(boundary_time,boundary_id))
    ORDER BY o.published_at DESC,o.post_id DESC LIMIT p_limit
  ) page;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_routine_template(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid template request' USING ERRCODE='22023'; END IF;
  SELECT jsonb_build_object('template_read_version',1,'actor_id',a.actor_id,'post_id',o.post_id,
    'publication_revision',o.consent_revision,
    'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'audience',o.audience,'projection',o.review_json::jsonb->'projection') INTO result
  FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
  WHERE o.post_id=p_post AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
    AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
    AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience);
  IF NOT FOUND THEN RAISE EXCEPTION 'Template unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_routine_template_actor(p_owner uuid,p_session uuid,p_profile uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE actor uuid;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_profile IS NULL THEN
    RAISE EXCEPTION 'Invalid template profile' USING ERRCODE='22023';
  END IF;
  SELECT a.actor_id INTO actor
  FROM private.saker_publication_actors a
  WHERE a.owner_id=p_profile
    AND EXISTS (SELECT 1 FROM public.user_profiles WHERE id=p_profile)
    AND EXISTS (SELECT 1 FROM private.saker_publication_operations o
      WHERE o.owner_id=a.owner_id AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
        AND o.review_json::jsonb->'projection'->>'kind'='routine_template'
        AND private.saker_routine_template_visible(p_owner,o.owner_id,o.audience));
  RETURN jsonb_build_object('actor_lookup_version',1,'profile_user_id',p_profile,'actor_id',actor);
END $$;

CREATE OR REPLACE FUNCTION private.saker_publication_view(p_author uuid,p_operation uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('publication_read_version',1,'actor_id',a.actor_id,
    'post_id',o.post_id,'publication_revision',o.consent_revision,
    'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'audience',o.audience,'caption',o.review_json::jsonb->'caption',
    'projection',o.review_json::jsonb->'projection',
    'media',COALESCE((SELECT jsonb_agg(jsonb_build_object('asset_id',m.asset_id,'slot',m.slot,
      'mime_type','image/png','width',m.width,'height',m.height,'byte_length',m.byte_length,'sha256',m.sha256) ORDER BY m.slot)
      FROM private.saker_publication_assets m WHERE m.owner_id=o.owner_id
        AND m.operation_id=o.operation_id AND m.image_bytes IS NOT NULL),'[]'::jsonb))
  FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
  WHERE o.owner_id=p_author AND o.operation_id=p_operation AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible'
    AND o.consent_revision=1 AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template');
$$;

CREATE OR REPLACE FUNCTION public.saker_profile_publications(p_owner uuid,p_session uuid,p_profile uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb; boundary_time timestamptz; boundary_id uuid; candidate_count integer; admitted_count integer;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_profile IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid publication request' USING ERRCODE='22023';
  END IF;
  IF p_before IS NOT NULL THEN
    SELECT o.published_at,o.post_id INTO boundary_time,boundary_id
    FROM private.saker_publication_operations o
    WHERE o.owner_id=p_profile AND o.post_id=p_before AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible'
      AND o.consent_revision=1 AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
      AND private.saker_publication_visible(p_owner,o.owner_id,o.audience);
    IF NOT FOUND THEN
      RETURN jsonb_build_object('publication_read_version',1,'profile_user_id',p_profile,'items','[]'::jsonb,'next_before',NULL);
    END IF;
  END IF;
  -- Full approved projections have a byte budget as well as a row budget. A
  -- short page can retain a cursor; clients must not infer completion by count.
  WITH candidates AS MATERIALIZED (
    SELECT o.published_at,o.post_id,private.saker_publication_view(o.owner_id,o.operation_id) AS item
    FROM private.saker_publication_operations o
    WHERE o.owner_id=p_profile AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
      AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
      AND private.saker_publication_visible(p_owner,o.owner_id,o.audience)
      AND (p_before IS NULL OR (o.published_at,o.post_id)<(boundary_time,boundary_id))
    ORDER BY o.published_at DESC,o.post_id DESC LIMIT p_limit
  ), budgeted AS (
    SELECT *,sum(octet_length(item::text)) OVER (ORDER BY published_at DESC,post_id DESC) AS bytes
    FROM candidates
  ), admitted AS (
    SELECT * FROM budgeted WHERE bytes<=524288
  )
  SELECT jsonb_build_object('publication_read_version',1,'profile_user_id',p_profile,
    'items',COALESCE((SELECT jsonb_agg(item ORDER BY published_at DESC,post_id DESC) FROM admitted),'[]'::jsonb),
    'next_before',CASE WHEN (SELECT count(*) FROM candidates)=p_limit
        OR EXISTS (SELECT 1 FROM budgeted WHERE bytes>524288)
      THEN (SELECT post_id FROM admitted ORDER BY published_at,post_id LIMIT 1) ELSE NULL END)
    ,(SELECT count(*) FROM candidates),(SELECT count(*) FROM admitted)
  INTO result,candidate_count,admitted_count;
  IF candidate_count>0 AND admitted_count=0 THEN
    -- Compact valid JSON can expand when jsonb renders extreme numeric exponents.
    -- No visible first item may silently turn into a completed empty page.
    RAISE EXCEPTION 'Publication projection exceeds recipient budget' USING ERRCODE='54000';
  END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_read(p_owner uuid,p_session uuid,p_post uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid publication request' USING ERRCODE='22023'; END IF;
  SELECT private.saker_publication_view(o.owner_id,o.operation_id) INTO result
  FROM private.saker_publication_operations o
  WHERE o.post_id=p_post AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
    AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
    AND private.saker_publication_visible(p_owner,o.owner_id,o.audience);
  IF result IS NULL THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_asset_read(p_owner uuid,p_session uuid,p_post uuid,p_asset uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_post IS NULL OR p_asset IS NULL THEN RAISE EXCEPTION 'Invalid publication request' USING ERRCODE='22023'; END IF;
  SELECT jsonb_build_object('publication_read_version',1,'actor_id',a.actor_id,
    'post_id',o.post_id,'publication_revision',o.consent_revision,'asset_id',m.asset_id,
    'slot',m.slot,'mime_type','image/png','width',m.width,'height',m.height,
    'byte_length',m.byte_length,'sha256',m.sha256,
    'image_base64',replace(encode(m.image_bytes,'base64'),chr(10),'')) INTO result
  FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
  JOIN private.saker_publication_assets m USING(owner_id,operation_id)
  WHERE o.post_id=p_post AND m.asset_id=p_asset AND o.state='published' AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND o.consent_revision=1
    AND m.image_bytes IS NOT NULL
    AND o.review_json::jsonb->'projection'->>'kind' IN ('workout_summary','routine_template')
    AND private.saker_publication_visible(p_owner,o.owner_id,o.audience);
  IF result IS NULL THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION private.saker_publication_engagement_available(p_viewer uuid,p_post uuid,p_comment uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM private.saker_publication_operations o WHERE o.post_id=p_post AND o.state='published' AND o.consent_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible' AND private.saker_publication_visible(p_viewer,o.owner_id,o.audience))
 AND (p_comment IS NULL OR EXISTS(SELECT 1 FROM private.saker_publication_comments c WHERE c.post_id=p_post AND c.comment_id=p_comment AND c.deleted_at IS NULL AND private.saker_publication_comment_view(p_viewer,p_post,p_comment) IS NOT NULL));
$$;

CREATE OR REPLACE FUNCTION public.saker_publication_comment_create(p_owner uuid,p_session uuid,p_post uuid,p_request uuid,p_body text,p_parent uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;prior private.saker_publication_comments;digest text;parent_author uuid;new_comment uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_body IS NULL OR char_length(p_body) NOT BETWEEN 1 AND 2000 OR octet_length(p_body)>8000 OR btrim(p_body,E' \t\r\n')='' OR translate(p_body,E'\t\n\r','') ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid publication comment' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',1,'kind','comment_create','post_id',p_post,'parent_comment_id',p_parent,'body',p_body)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_comments WHERE author_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.post_id<>p_post OR prior.request_sha256<>digest THEN RAISE EXCEPTION 'Comment request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_comment_receipt(p_owner,p_request);
 END IF;
 -- Serialize bounded author admission before publication (same order as prepare).
 INSERT INTO private.saker_publication_actors(owner_id) VALUES(p_owner) ON CONFLICT(owner_id) DO NOTHING;
 PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 -- Recipient FK locks precede publication locks, including account-deletion cascades.
 PERFORM 1 FROM auth.users WHERE id IN(
  SELECT owner_id FROM private.saker_publication_operations WHERE post_id=p_post
  UNION SELECT author_id FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_parent
 ) ORDER BY id FOR SHARE;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 SELECT * INTO prior FROM private.saker_publication_comments WHERE author_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.post_id<>p_post OR prior.request_sha256<>digest THEN RAISE EXCEPTION 'Comment request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_comment_receipt(p_owner,p_request);
 END IF;
 IF publication.post_id IS NULL OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR publication.moderation_state<>'visible' OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 -- Retained tombstones count too; exact receipts above always remain recoverable.
 IF (SELECT count(*) FROM private.saker_publication_comments WHERE author_id=p_owner)>=16384 OR (SELECT count(*) FROM private.saker_publication_comments WHERE post_id=p_post)>=4096 THEN RAISE EXCEPTION 'Comment quota exceeded' USING ERRCODE='54000';END IF;
 IF p_parent IS NOT NULL THEN
  SELECT author_id INTO parent_author FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_parent AND deleted_at IS NULL AND moderation_state='visible' AND requested_parent_id IS NULL;
  IF NOT FOUND OR NOT private.saker_publication_visible(p_owner,parent_author,'public') THEN RAISE EXCEPTION 'Parent comment unavailable' USING ERRCODE='P0002';END IF;
 END IF;
 INSERT INTO private.saker_publication_comments(post_id,author_id,request_id,request_sha256,parent_comment_id,requested_parent_id,body) VALUES(p_post,p_owner,p_request,digest,p_parent,p_parent,p_body) RETURNING comment_id INTO new_comment;
 IF publication.owner_id<>p_owner THEN
  INSERT INTO private.saker_publication_notifications(recipient_id,author_id,post_id,comment_id,source_comment_id,kind) VALUES(publication.owner_id,p_owner,p_post,new_comment,new_comment,'comment');
 END IF;
 IF p_parent IS NOT NULL AND parent_author<>p_owner AND parent_author<>publication.owner_id THEN
  INSERT INTO private.saker_publication_notifications(recipient_id,author_id,post_id,comment_id,source_comment_id,kind) VALUES(parent_author,p_owner,p_post,new_comment,new_comment,'reply');
 END IF;
 RETURN private.saker_publication_comment_receipt(p_owner,p_request);
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_comment_read(p_owner uuid,p_session uuid,p_post uuid,p_comment uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_comment IS NULL THEN RAISE EXCEPTION 'Invalid comment request' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR publication.moderation_state<>'visible' OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 result:=private.saker_publication_comment_view(p_owner,p_post,p_comment);
 IF result IS NULL THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_comments(p_owner uuid,p_session uuid,p_post uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;boundary_time timestamptz;boundary_id uuid;rows jsonb;items jsonb;result jsonb;next_id uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Invalid comment page' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR publication.moderation_state<>'visible' OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 IF p_before IS NOT NULL THEN
  SELECT c.created_at,c.comment_id INTO boundary_time,boundary_id FROM private.saker_publication_comments c WHERE c.post_id=p_post AND c.comment_id=p_before AND private.saker_publication_comment_view(p_owner,p_post,c.comment_id) IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment cursor unavailable; refresh required' USING ERRCODE='22023';END IF;
 END IF;
 SELECT COALESCE(jsonb_agg(item ORDER BY created_at DESC,comment_id DESC),'[]'::jsonb) INTO rows FROM (
  SELECT c.created_at,c.comment_id,private.saker_publication_comment_view(p_owner,p_post,c.comment_id) AS item
  FROM private.saker_publication_comments c WHERE c.post_id=p_post AND c.moderation_state='visible' AND private.saker_publication_comment_view(p_owner,p_post,c.comment_id) IS NOT NULL
  AND(p_before IS NULL OR(c.created_at,c.comment_id)<(boundary_time,boundary_id)) ORDER BY c.created_at DESC,c.comment_id DESC LIMIT p_limit+1
 )page;
 SELECT COALESCE(jsonb_agg(value ORDER BY ordinal),'[]'::jsonb) INTO items FROM jsonb_array_elements(rows) WITH ORDINALITY AS entry(value,ordinal) WHERE ordinal<=p_limit;
 IF jsonb_array_length(rows)>p_limit THEN next_id:=(items->(p_limit-1)->>'comment_id')::uuid;END IF;
 result:=jsonb_build_object('comment_read_version',1,'post_id',p_post,'items',items,'next_before',next_id);
 IF octet_length(result::text)>524288 THEN RAISE EXCEPTION 'Comment page too large' USING ERRCODE='54000';END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_comment_root(p_owner uuid,p_session uuid,p_post uuid,p_comment uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;source private.saker_publication_comments;root jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_comment IS NULL THEN RAISE EXCEPTION 'Invalid comment root request' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR publication.moderation_state<>'visible' OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO source FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment;
 IF NOT FOUND OR private.saker_publication_comment_view(p_owner,p_post,p_comment) IS NULL THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
 IF source.requested_parent_id IS NULL THEN root:=private.saker_publication_comment_view(p_owner,p_post,p_comment);
 ELSE root:=private.saker_publication_comment_view(p_owner,p_post,source.requested_parent_id);END IF;
 -- A physically erased root cannot turn a surviving reply into a new root.
 -- Return no original erased UUID/actor/body; root tombstones may be displayed
 -- while present, with reply admission still independently checked by create.
 RETURN jsonb_build_object('comment_root_version',1,'post_id',p_post,'comment_id',p_comment,'state',CASE WHEN root IS NULL THEN 'unavailable' ELSE 'available' END,'root',root);
END $$;

CREATE OR REPLACE FUNCTION public.saker_publication_report(p_owner uuid,p_session uuid,p_post uuid,p_request uuid,p_reason text,p_note text DEFAULT NULL,p_comment uuid DEFAULT NULL)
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
  IF NOT FOUND OR publication.owner_id<>publication_owner OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR publication.moderation_state<>'visible' OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Report target unavailable' USING ERRCODE='P0002';END IF;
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

CREATE FUNCTION private.saker_publication_moderation_receipt(p_owner uuid,p_request uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('moderation_version',1,'request_id',r.request_id,'report_id',r.report_id,'report_revision',r.report_revision,'post_id',r.post_id,'comment_id',r.comment_id,'revision',r.result_revision,'state',r.result_state,'action',r.action,'moderated_at',to_char(r.moderated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))FROM private.saker_publication_moderation_requests r WHERE operator_id=p_owner AND request_id=p_request;
$$;
CREATE FUNCTION public.saker_publication_report_moderation(p_owner uuid,p_session uuid,p_report uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target private.saker_publication_report_cases;publication private.saker_publication_operations;comment private.saker_publication_comments;state text;revision integer;available boolean;granted boolean;
BEGIN
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'reports_read');
 IF p_report IS NULL THEN RAISE EXCEPTION 'Invalid moderation target' USING ERRCODE='22023';END IF;
 SELECT * INTO target FROM private.saker_publication_report_cases WHERE report_id=p_report;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=target.post_id AND owner_id=target.publication_owner_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
 state:=publication.moderation_state;revision:=publication.moderation_revision;
 available:=publication.state='published' AND publication.consent_revision=1 AND publication.withdrawn_at IS NULL;
 IF target.comment_id IS NOT NULL THEN
  SELECT * INTO comment FROM private.saker_publication_comments WHERE post_id=target.post_id AND comment_id=target.comment_id AND author_id=target.target_owner_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
  state:=comment.moderation_state;revision:=comment.moderation_revision;available:=available AND comment.deleted_at IS NULL;
 END IF;
 SELECT EXISTS(SELECT 1 FROM private.saker_publication_operator_grants WHERE operator_id=p_owner AND capability='publications_moderate')INTO granted;
 RETURN jsonb_build_object('moderation_version',1,'report_id',target.report_id,'report_revision',target.revision,'post_id',target.post_id,'comment_id',target.comment_id,'revision',revision,'state',state,'can_hide',granted AND available AND state='visible','can_restore',granted AND available AND state='hidden');
END $$;
CREATE FUNCTION public.saker_publication_report_moderate(p_owner uuid,p_session uuid,p_report uuid,p_request uuid,p_expected_report_revision integer,p_expected_revision integer,p_action text,p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE digest text;prior private.saker_publication_moderation_requests;hint private.saker_publication_report_cases;target private.saker_publication_report_cases;publication private.saker_publication_operations;comment private.saker_publication_comments;target_state text;revision integer;instant timestamptz;
BEGIN
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'reports_read');
 PERFORM private.saker_publication_operator_authorize(p_owner,p_session,'publications_moderate');
 IF p_report IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR p_expected_report_revision IS NULL OR p_expected_report_revision NOT BETWEEN 1 AND 1000000 OR p_expected_revision IS NULL OR p_expected_revision NOT BETWEEN 1 AND 999999 OR p_action IS NULL OR p_action NOT IN('hide','restore')OR(p_note IS NOT NULL AND(char_length(p_note)NOT BETWEEN 1 AND 1000 OR octet_length(p_note)>4000 OR p_note<>btrim(p_note,E' \t\r\n')OR translate(p_note,E'\t\n\r','')~'[[:cntrl:]]'OR p_note~U&'[\007F-\009F\202A-\202E\2066-\2069]'))THEN RAISE EXCEPTION 'Invalid moderation command' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',1,'report_id',p_report,'request_id',p_request,'expected_report_revision',p_expected_report_revision,'expected_revision',p_expected_revision,'action',p_action,'note',p_note)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_moderation_requests WHERE operator_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Moderation request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_moderation_receipt(p_owner,p_request);
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('saker-publication-moderation:'||p_owner::text,0));
 SELECT * INTO prior FROM private.saker_publication_moderation_requests WHERE operator_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Moderation request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_moderation_receipt(p_owner,p_request);
 END IF;
 IF(SELECT count(*)FROM private.saker_publication_moderation_requests WHERE operator_id=p_owner)>=32768 THEN RAISE EXCEPTION 'Moderation request quota exceeded' USING ERRCODE='54000';END IF;
 SELECT * INTO hint FROM private.saker_publication_report_cases WHERE report_id=p_report;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 -- Auth precedes publication, then comment, then report, as for intake. Triage
 -- takes only Auth then report and never asks for content locks afterwards.
 PERFORM id FROM auth.users WHERE id=ANY(ARRAY[p_owner,hint.reporter_id,hint.target_owner_id,hint.publication_owner_id])ORDER BY id FOR SHARE;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=hint.post_id AND owner_id=hint.publication_owner_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
 IF hint.comment_id IS NOT NULL THEN
  SELECT * INTO comment FROM private.saker_publication_comments WHERE post_id=hint.post_id AND comment_id=hint.comment_id AND author_id=hint.target_owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Moderation target unavailable' USING ERRCODE='P0002';END IF;
 END IF;
 SELECT * INTO target FROM private.saker_publication_report_cases WHERE report_id=p_report FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Report unavailable' USING ERRCODE='P0002';END IF;
 IF(target.reporter_id,target.target_owner_id,target.publication_owner_id,target.post_id,target.comment_id)IS DISTINCT FROM(hint.reporter_id,hint.target_owner_id,hint.publication_owner_id,hint.post_id,hint.comment_id)THEN RAISE EXCEPTION 'Moderation target conflict' USING ERRCODE='P4001';END IF;
 target_state:=CASE WHEN target.comment_id IS NULL THEN publication.moderation_state ELSE comment.moderation_state END;
 revision:=CASE WHEN target.comment_id IS NULL THEN publication.moderation_revision ELSE comment.moderation_revision END;
 IF target.revision<>p_expected_report_revision OR revision<>p_expected_revision OR (p_action='hide' AND target_state<>'visible') OR(p_action='restore' AND target_state<>'hidden') OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR(target.comment_id IS NOT NULL AND comment.deleted_at IS NOT NULL)THEN RAISE EXCEPTION 'Moderation revision/transition refused' USING ERRCODE='P4001';END IF;
 instant:=date_trunc('milliseconds',clock_timestamp());target_state:=CASE WHEN p_action='hide' THEN 'hidden' ELSE 'visible' END;
 INSERT INTO private.saker_publication_moderation_requests(operator_id,request_id,request_sha256,report_id,report_revision,post_id,comment_id,action,result_revision,result_state,moderated_at)VALUES(p_owner,p_request,digest,p_report,target.revision,target.post_id,target.comment_id,p_action,revision+1,target_state,instant);
 IF p_note IS NOT NULL THEN INSERT INTO private.saker_publication_moderation_notes(operator_id,request_id,report_id,review_note)VALUES(p_owner,p_request,p_report,p_note);END IF;
 IF target.comment_id IS NULL THEN UPDATE private.saker_publication_operations SET moderation_state=target_state,moderation_revision=revision+1 WHERE post_id=target.post_id;
 ELSE UPDATE private.saker_publication_comments SET moderation_state=target_state,moderation_revision=revision+1 WHERE post_id=target.post_id AND comment_id=target.comment_id;END IF;
 RETURN private.saker_publication_moderation_receipt(p_owner,p_request);
END $$;
REVOKE ALL ON FUNCTION private.saker_publication_moderation_receipt(uuid,uuid),private.saker_publication_operator_authorize(uuid,uuid,text),private.saker_publication_purge_reports(uuid)FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
REVOKE ALL ON FUNCTION public.saker_publication_report_moderation(uuid,uuid,uuid),public.saker_publication_report_moderate(uuid,uuid,uuid,uuid,integer,integer,text,text)FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_report_moderation(uuid,uuid,uuid),public.saker_publication_report_moderate(uuid,uuid,uuid,uuid,integer,integer,text,text)TO saker_publication_executor;
NOTIFY pgrst,'reload schema';
COMMIT;
