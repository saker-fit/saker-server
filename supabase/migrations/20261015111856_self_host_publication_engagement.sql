-- Local synthetic engagement namespace; no private/legacy post identifiers.
BEGIN;
CREATE TABLE private.saker_publication_reactions (
 reaction_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL REFERENCES private.saker_publication_actors(owner_id) ON DELETE CASCADE,
 post_id uuid NOT NULL,
 comment_id uuid,
 request_id uuid NOT NULL,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 undone_at timestamptz,
 UNIQUE(owner_id,request_id),
 -- Retained opaque target identity deliberately has no cascading target FK.
 -- A surviving reactor must recover its own receipt after target account deletion.
 CHECK(undone_at IS NULL OR undone_at>=created_at)
);
CREATE UNIQUE INDEX saker_publication_reaction_active_post ON private.saker_publication_reactions(owner_id,post_id) WHERE comment_id IS NULL AND undone_at IS NULL;
CREATE UNIQUE INDEX saker_publication_reaction_active_comment ON private.saker_publication_reactions(owner_id,post_id,comment_id) WHERE comment_id IS NOT NULL AND undone_at IS NULL;
CREATE INDEX saker_publication_reaction_target ON private.saker_publication_reactions(post_id,comment_id);
ALTER TABLE private.saker_publication_reactions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_reactions FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
COMMENT ON TABLE private.saker_publication_reactions IS 'Separate explicit Like commands and monotone Undo tombstones. A stale Like replay never reactivates an undone command. Target deletion suppresses live state without deleting a surviving owner''s receipt. No private outbox or legacy social identifiers.';

CREATE TABLE private.saker_publication_notifications (
 notification_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 recipient_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 author_id uuid NOT NULL REFERENCES private.saker_publication_actors(owner_id) ON DELETE CASCADE,
 post_id uuid NOT NULL REFERENCES private.saker_publication_operations(post_id) ON DELETE CASCADE,
 comment_id uuid,
 reaction_id uuid REFERENCES private.saker_publication_reactions(reaction_id) ON DELETE CASCADE,
 source_comment_id uuid REFERENCES private.saker_publication_comments(comment_id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('post_like','comment_like','comment','reply')),
 created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds',clock_timestamp()),
 read_at timestamptz,
 FOREIGN KEY(post_id,comment_id) REFERENCES private.saker_publication_comments(post_id,comment_id) ON DELETE CASCADE,
 CHECK(author_id<>recipient_id),
 CHECK((kind='post_like' AND reaction_id IS NOT NULL AND source_comment_id IS NULL AND comment_id IS NULL) OR
       (kind='comment_like' AND reaction_id IS NOT NULL AND source_comment_id IS NULL AND comment_id IS NOT NULL) OR
       (kind IN ('comment','reply') AND reaction_id IS NULL AND source_comment_id IS NOT NULL AND comment_id IS NOT NULL AND comment_id=source_comment_id)),
 CHECK(read_at IS NULL OR read_at>=created_at)
);
CREATE UNIQUE INDEX saker_publication_notification_reaction ON private.saker_publication_notifications(recipient_id,reaction_id) WHERE reaction_id IS NOT NULL;
CREATE UNIQUE INDEX saker_publication_notification_comment ON private.saker_publication_notifications(recipient_id,source_comment_id) WHERE source_comment_id IS NOT NULL;
CREATE INDEX saker_publication_notification_order ON private.saker_publication_notifications(recipient_id,created_at DESC,notification_id DESC);
ALTER TABLE private.saker_publication_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_notifications FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
COMMENT ON TABLE private.saker_publication_notifications IS 'Typed opaque publication destinations. One event per effective source and recipient, no copied body/name/profile/fitness payload. Reads recheck current source and visibility. No email or push delivery.';

CREATE FUNCTION private.saker_publication_engagement_available(p_viewer uuid,p_post uuid,p_comment uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM private.saker_publication_operations o WHERE o.post_id=p_post AND o.state='published' AND o.consent_revision=1 AND o.withdrawn_at IS NULL AND private.saker_publication_visible(p_viewer,o.owner_id,o.audience))
 AND (p_comment IS NULL OR EXISTS(SELECT 1 FROM private.saker_publication_comments c WHERE c.post_id=p_post AND c.comment_id=p_comment AND c.deleted_at IS NULL AND private.saker_publication_comment_view(p_viewer,p_post,p_comment) IS NOT NULL));
$$;
CREATE FUNCTION private.saker_publication_reaction_receipt(p_owner uuid,p_request uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('reaction_version',1,'request_id',r.request_id,'reaction_id',r.reaction_id,'post_id',r.post_id,'comment_id',r.comment_id,'actor_id',a.actor_id,'reaction_revision',CASE WHEN r.undone_at IS NULL THEN 1 ELSE 2 END,'state',CASE WHEN r.undone_at IS NULL THEN 'liked' ELSE 'undone' END,'created_at',to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'undone_at',CASE WHEN r.undone_at IS NOT NULL THEN to_char(r.undone_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)
 FROM private.saker_publication_reactions r JOIN private.saker_publication_actors a USING(owner_id) WHERE r.owner_id=p_owner AND r.request_id=p_request;
$$;
CREATE FUNCTION public.saker_publication_like(p_owner uuid,p_session uuid,p_post uuid,p_request uuid,p_comment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE prior private.saker_publication_reactions;digest text;recipient uuid;reaction uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_request IS NULL OR p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid publication Like' USING ERRCODE='22023';END IF;
 digest:=encode(extensions.digest(convert_to(jsonb_build_object('version',1,'kind','like','post_id',p_post,'comment_id',p_comment)::text,'UTF8'),'sha256'),'hex');
 SELECT * INTO prior FROM private.saker_publication_reactions WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Like request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_reaction_receipt(p_owner,p_request);
 END IF;
 -- Same author admission -> publication order as publication prepare/comments.
 INSERT INTO private.saker_publication_actors(owner_id) VALUES(p_owner) ON CONFLICT(owner_id) DO NOTHING;
 PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 -- Recipient FK locks precede publication locks, including account-deletion cascades.
 PERFORM 1 FROM auth.users WHERE id IN(
  SELECT owner_id FROM private.saker_publication_operations WHERE post_id=p_post
  UNION SELECT author_id FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment
 ) ORDER BY id FOR SHARE;
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 SELECT * INTO prior FROM private.saker_publication_reactions WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.request_sha256<>digest THEN RAISE EXCEPTION 'Like request conflict' USING ERRCODE='23505';END IF;
  RETURN private.saker_publication_reaction_receipt(p_owner,p_request);
 END IF;
 IF NOT private.saker_publication_engagement_available(p_owner,p_post,p_comment) THEN RAISE EXCEPTION 'Publication target unavailable' USING ERRCODE='P0002';END IF;
 IF (SELECT count(*) FROM private.saker_publication_reactions WHERE owner_id=p_owner)>=32768 OR (SELECT count(*) FROM private.saker_publication_reactions WHERE post_id=p_post)>=8192 THEN RAISE EXCEPTION 'Like quota exceeded' USING ERRCODE='54000';END IF;
 IF p_comment IS NULL THEN SELECT owner_id INTO recipient FROM private.saker_publication_operations WHERE post_id=p_post;
 ELSE SELECT author_id INTO recipient FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment;END IF;
 INSERT INTO private.saker_publication_reactions(owner_id,post_id,comment_id,request_id,request_sha256) VALUES(p_owner,p_post,p_comment,p_request,digest) RETURNING reaction_id INTO reaction;
 IF recipient<>p_owner THEN
  INSERT INTO private.saker_publication_notifications(recipient_id,author_id,post_id,comment_id,reaction_id,kind) VALUES(recipient,p_owner,p_post,p_comment,reaction,CASE WHEN p_comment IS NULL THEN 'post_like' ELSE 'comment_like' END);
 END IF;
 RETURN private.saker_publication_reaction_receipt(p_owner,p_request);
END $$;
CREATE FUNCTION public.saker_publication_unlike(p_owner uuid,p_session uuid,p_post uuid,p_reaction uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE target private.saker_publication_reactions;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_reaction IS NULL THEN RAISE EXCEPTION 'Invalid publication Undo' USING ERRCODE='22023';END IF;
 -- Own cleanup is possible after target deletion, withdrawal or block. Never
 -- select another actor's receipt or accept a target-only blind Undo.
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR UPDATE;
 SELECT * INTO target FROM private.saker_publication_reactions WHERE post_id=p_post AND reaction_id=p_reaction AND owner_id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Like unavailable' USING ERRCODE='P0002';END IF;
 UPDATE private.saker_publication_reactions SET undone_at=GREATEST(created_at,date_trunc('milliseconds',clock_timestamp())) WHERE reaction_id=p_reaction AND undone_at IS NULL;
 RETURN private.saker_publication_reaction_receipt(p_owner,target.request_id);
END $$;
CREATE FUNCTION public.saker_publication_engagement(p_owner uuid,p_session uuid,p_post uuid,p_comment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE total bigint;own_reaction uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid engagement target' USING ERRCODE='22023';END IF;
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT private.saker_publication_engagement_available(p_owner,p_post,p_comment) THEN RAISE EXCEPTION 'Publication target unavailable' USING ERRCODE='P0002';END IF;
 SELECT count(*),max(CASE WHEN r.owner_id=p_owner THEN r.reaction_id::text END)::uuid INTO total,own_reaction FROM private.saker_publication_reactions r WHERE r.post_id=p_post AND r.comment_id IS NOT DISTINCT FROM p_comment AND r.undone_at IS NULL AND private.saker_publication_visible(p_owner,r.owner_id,'public');
 RETURN jsonb_build_object('engagement_version',1,'post_id',p_post,'comment_id',p_comment,'like_count',total,'liked_by_me',own_reaction IS NOT NULL,'my_reaction_id',own_reaction);
END $$;
CREATE FUNCTION private.saker_publication_notification_view(p_owner uuid,p_notification uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('publication_notification_version',1,'notification_id',n.notification_id,'kind',n.kind,'actor_id',a.actor_id,'post_id',n.post_id,'comment_id',n.comment_id,'created_at',to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'read_at',CASE WHEN n.read_at IS NOT NULL THEN to_char(n.read_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)
 FROM private.saker_publication_notifications n JOIN private.saker_publication_actors a ON a.owner_id=n.author_id
 WHERE n.recipient_id=p_owner AND n.notification_id=p_notification AND private.saker_publication_visible(p_owner,n.author_id,'public') AND private.saker_publication_engagement_available(p_owner,n.post_id,n.comment_id)
 AND ((n.reaction_id IS NOT NULL AND EXISTS(SELECT 1 FROM private.saker_publication_reactions r WHERE r.reaction_id=n.reaction_id AND r.owner_id=n.author_id AND r.post_id=n.post_id AND r.comment_id IS NOT DISTINCT FROM n.comment_id AND r.undone_at IS NULL)) OR
      (n.source_comment_id IS NOT NULL AND EXISTS(SELECT 1 FROM private.saker_publication_comments c WHERE c.comment_id=n.source_comment_id AND c.post_id=n.post_id AND c.author_id=n.author_id AND c.deleted_at IS NULL)));
$$;
CREATE FUNCTION public.saker_publication_notifications(p_owner uuid,p_session uuid,p_limit integer DEFAULT 20,p_before uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE boundary_time timestamptz;boundary_id uuid;rows jsonb;items jsonb;next_id uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'Invalid notification page' USING ERRCODE='22023';END IF;
 IF p_before IS NOT NULL THEN
  SELECT n.created_at,n.notification_id INTO boundary_time,boundary_id FROM private.saker_publication_notifications n WHERE n.recipient_id=p_owner AND n.notification_id=p_before AND private.saker_publication_notification_view(p_owner,n.notification_id) IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Notification cursor unavailable; refresh required' USING ERRCODE='22023';END IF;
 END IF;
 SELECT COALESCE(jsonb_agg(item ORDER BY created_at DESC,notification_id DESC),'[]'::jsonb) INTO rows FROM (
  SELECT n.created_at,n.notification_id,private.saker_publication_notification_view(p_owner,n.notification_id) AS item FROM private.saker_publication_notifications n
  WHERE n.recipient_id=p_owner AND private.saker_publication_notification_view(p_owner,n.notification_id) IS NOT NULL AND(p_before IS NULL OR(n.created_at,n.notification_id)<(boundary_time,boundary_id)) ORDER BY n.created_at DESC,n.notification_id DESC LIMIT p_limit+1
 )page;
 SELECT COALESCE(jsonb_agg(value ORDER BY ordinal),'[]'::jsonb) INTO items FROM jsonb_array_elements(rows) WITH ORDINALITY AS entry(value,ordinal) WHERE ordinal<=p_limit;
 IF jsonb_array_length(rows)>p_limit THEN next_id:=(items->(p_limit-1)->>'notification_id')::uuid;END IF;
 RETURN jsonb_build_object('publication_notification_version',1,'items',items,'next_before',next_id);
END $$;
CREATE FUNCTION public.saker_publication_notification_count(p_owner uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE total bigint;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 SELECT count(*) INTO total FROM private.saker_publication_notifications n WHERE n.recipient_id=p_owner AND n.read_at IS NULL AND private.saker_publication_notification_view(p_owner,n.notification_id) IS NOT NULL;
 RETURN jsonb_build_object('publication_notification_version',1,'unread_count',total);
END $$;
CREATE FUNCTION public.saker_publication_notification_read(p_owner uuid,p_session uuid,p_notification uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 PERFORM 1 FROM private.saker_publication_notifications WHERE recipient_id=p_owner AND notification_id=p_notification FOR UPDATE;
 result:=private.saker_publication_notification_view(p_owner,p_notification);
 IF result IS NULL THEN RAISE EXCEPTION 'Notification unavailable' USING ERRCODE='P0002';END IF;
 UPDATE private.saker_publication_notifications SET read_at=GREATEST(created_at,date_trunc('milliseconds',clock_timestamp())) WHERE recipient_id=p_owner AND notification_id=p_notification AND read_at IS NULL;
 RETURN private.saker_publication_notification_view(p_owner,p_notification);
END $$;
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
 IF publication.post_id IS NULL OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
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

REVOKE ALL ON FUNCTION private.saker_publication_engagement_available(uuid,uuid,uuid),private.saker_publication_reaction_receipt(uuid,uuid),private.saker_publication_notification_view(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
REVOKE ALL ON FUNCTION public.saker_publication_like(uuid,uuid,uuid,uuid,uuid),public.saker_publication_unlike(uuid,uuid,uuid,uuid),public.saker_publication_engagement(uuid,uuid,uuid,uuid),public.saker_publication_notifications(uuid,uuid,integer,uuid),public.saker_publication_notification_count(uuid,uuid),public.saker_publication_notification_read(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_like(uuid,uuid,uuid,uuid,uuid),public.saker_publication_unlike(uuid,uuid,uuid,uuid),public.saker_publication_engagement(uuid,uuid,uuid,uuid),public.saker_publication_notifications(uuid,uuid,integer,uuid),public.saker_publication_notification_count(uuid,uuid),public.saker_publication_notification_read(uuid,uuid,uuid) TO saker_publication_executor;
NOTIFY pgrst,'reload schema';
COMMIT;
