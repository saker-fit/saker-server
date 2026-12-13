
-- Separate explicit authored comments for local synthetic publication composition.
-- Forward20 only; no legacy comment identifiers or production activation.
BEGIN;
CREATE TABLE private.saker_publication_comments (
 comment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 post_id uuid NOT NULL REFERENCES private.saker_publication_operations(post_id) ON DELETE CASCADE,
 author_id uuid NOT NULL REFERENCES private.saker_publication_actors(owner_id) ON DELETE CASCADE,
 request_id uuid NOT NULL,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[0-9a-f]{64}$'),
 parent_comment_id uuid,
 requested_parent_id uuid,
 body text,
 created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 deleted_at timestamptz,
 moderation_state text NOT NULL DEFAULT 'visible' CHECK(moderation_state IN ('visible','hidden')),
 UNIQUE(author_id,request_id),UNIQUE(post_id,comment_id),
 FOREIGN KEY(post_id,parent_comment_id) REFERENCES private.saker_publication_comments(post_id,comment_id) ON DELETE SET NULL(parent_comment_id),
 CHECK(parent_comment_id IS NULL OR parent_comment_id<>comment_id),
 CHECK((deleted_at IS NULL AND body IS NOT NULL) OR (deleted_at IS NOT NULL AND body IS NULL)),
 CHECK(body IS NULL OR (char_length(body) BETWEEN 1 AND 2000 AND octet_length(body)<=8000))
);
ALTER TABLE private.saker_publication_comments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_comments FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
CREATE INDEX saker_publication_comment_order ON private.saker_publication_comments(post_id,created_at DESC,comment_id DESC);
CREATE INDEX saker_publication_comment_parent ON private.saker_publication_comments(post_id,parent_comment_id) WHERE parent_comment_id IS NOT NULL;
CREATE INDEX saker_publication_comment_author ON private.saker_publication_comments(author_id,post_id);
COMMENT ON TABLE private.saker_publication_comments IS 'Explicit authored comment namespace; never legacy user_posts/comments or private fitness IDs. Actor identity allocation does not publish an actor card or enable federation. Deleted body is erased; request digest preserves idempotence.';
CREATE FUNCTION private.saker_publication_comment_receipt(p_author uuid,p_request uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('comment_version',1,'request_id',c.request_id,'comment_id',c.comment_id,'post_id',c.post_id,'actor_id',a.actor_id,'parent_comment_id',c.requested_parent_id,'comment_revision',CASE WHEN c.deleted_at IS NULL THEN 1 ELSE 2 END,'state',CASE WHEN c.deleted_at IS NULL THEN 'created' ELSE 'deleted' END,'created_at',to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'deleted_at',CASE WHEN c.deleted_at IS NOT NULL THEN to_char(c.deleted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)
 FROM private.saker_publication_comments c JOIN private.saker_publication_actors a ON a.owner_id=c.author_id
 WHERE c.author_id=p_author AND c.request_id=p_request;
$$;
CREATE FUNCTION public.saker_publication_comment_create(p_owner uuid,p_session uuid,p_post uuid,p_request uuid,p_body text,p_parent uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;prior private.saker_publication_comments;digest text;parent_author uuid;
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
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 SELECT * INTO prior FROM private.saker_publication_comments WHERE author_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.post_id<>p_post OR prior.request_sha256<>digest THEN RAISE EXCEPTION 'Comment request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_comment_receipt(p_owner,p_request);
 END IF;
 IF publication.post_id IS NULL OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 -- Retained tombstones count too; exact receipts above always remain recoverable.
 IF (SELECT count(*) FROM private.saker_publication_comments WHERE author_id=p_owner)>=16384 OR (SELECT count(*) FROM private.saker_publication_comments WHERE post_id=p_post)>=4096 THEN RAISE EXCEPTION 'Comment quota exceeded' USING ERRCODE='54000';END IF;
 IF p_parent IS NOT NULL THEN
  SELECT author_id INTO parent_author FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_parent AND deleted_at IS NULL AND moderation_state='visible' AND requested_parent_id IS NULL;
  IF NOT FOUND OR NOT private.saker_publication_visible(p_owner,parent_author,'public') THEN RAISE EXCEPTION 'Parent comment unavailable' USING ERRCODE='P0002';END IF;
 END IF;
 INSERT INTO private.saker_publication_comments(post_id,author_id,request_id,request_sha256,parent_comment_id,requested_parent_id,body) VALUES(p_post,p_owner,p_request,digest,p_parent,p_parent,p_body);
 RETURN private.saker_publication_comment_receipt(p_owner,p_request);
END $$;
CREATE FUNCTION public.saker_publication_comment_delete(p_owner uuid,p_session uuid,p_post uuid,p_comment uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target private.saker_publication_comments;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_comment IS NULL THEN RAISE EXCEPTION 'Invalid comment deletion' USING ERRCODE='22023';END IF;
 -- Always same lock order as create/withdraw; own deletion remains possible
 -- after a block or publication withdrawal, without revealing another body.
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO target FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment AND author_id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
 UPDATE private.saker_publication_comments SET body=NULL,deleted_at=GREATEST(created_at,date_trunc('milliseconds',clock_timestamp())) WHERE comment_id=p_comment AND deleted_at IS NULL;
 RETURN private.saker_publication_comment_receipt(p_owner,target.request_id);
END $$;

-- PG17 pinned by images.lock.json supports column-list SET NULL for ON DELETE:
-- https://www.postgresql.org/docs/17/sql-createtable.html
-- A deleted comment author cannot block account deletion or erase foreign replies.
CREATE FUNCTION private.saker_publication_comment_view(p_viewer uuid,p_post uuid,p_comment uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('comment_read_version',1,'post_id',c.post_id,'comment_id',c.comment_id,'actor_id',CASE WHEN c.deleted_at IS NULL THEN a.actor_id END,'parent_comment_id',c.parent_comment_id,'body',c.body,'state',CASE WHEN c.deleted_at IS NULL THEN 'visible' ELSE 'deleted' END,'created_at',to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'can_delete',c.author_id=p_viewer)
 FROM private.saker_publication_comments c JOIN private.saker_publication_actors a ON a.owner_id=c.author_id
 WHERE c.post_id=p_post AND c.comment_id=p_comment AND c.moderation_state='visible' AND private.saker_publication_visible(p_viewer,c.author_id,'public') AND (c.parent_comment_id IS NULL OR EXISTS(SELECT 1 FROM private.saker_publication_comments parent WHERE parent.post_id=c.post_id AND parent.comment_id=c.parent_comment_id AND parent.moderation_state='visible' AND private.saker_publication_visible(p_viewer,parent.author_id,'public')));
$$;
CREATE FUNCTION public.saker_publication_comment_read(p_owner uuid,p_session uuid,p_post uuid,p_comment uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_comment IS NULL THEN RAISE EXCEPTION 'Invalid comment request' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 result:=private.saker_publication_comment_view(p_owner,p_post,p_comment);
 IF result IS NULL THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
 RETURN result;
END $$;
CREATE FUNCTION public.saker_publication_comments(p_owner uuid,p_session uuid,p_post uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;boundary_time timestamptz;boundary_id uuid;rows jsonb;items jsonb;result jsonb;next_id uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Invalid comment page' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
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
REVOKE ALL ON FUNCTION private.saker_publication_comment_view(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
REVOKE ALL ON FUNCTION public.saker_publication_comment_read(uuid,uuid,uuid,uuid),public.saker_publication_comments(uuid,uuid,uuid,integer,uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_comment_read(uuid,uuid,uuid,uuid),public.saker_publication_comments(uuid,uuid,uuid,integer,uuid) TO saker_publication_executor;


REVOKE ALL ON FUNCTION private.saker_publication_comment_receipt(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
REVOKE ALL ON FUNCTION public.saker_publication_comment_create(uuid,uuid,uuid,uuid,text,uuid),public.saker_publication_comment_delete(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_comment_create(uuid,uuid,uuid,uuid,text,uuid),public.saker_publication_comment_delete(uuid,uuid,uuid,uuid) TO saker_publication_executor;
NOTIFY pgrst,'reload schema';
COMMIT;
