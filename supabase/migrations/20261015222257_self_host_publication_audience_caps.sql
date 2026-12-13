-- Local synthetic forward extension preserving child-author disclosure ceilings.
-- Preserve child-author disclosure limits before any post audience broadening.
-- Trigger helpers do not elevate privileges: approved SECURITY DEFINER RPCs
-- already perform these inserts as their validated owner; table grants stay shut.
BEGIN;
ALTER TABLE private.saker_publication_comments ADD COLUMN disclosure_audience text NOT NULL DEFAULT 'private'
 CHECK(disclosure_audience IN ('private','followers','public'));
ALTER TABLE private.saker_publication_reactions
 ADD COLUMN disclosure_audience text NOT NULL DEFAULT 'private' CHECK(disclosure_audience IN ('private','followers','public')),
 ADD COLUMN disclosure_owner_id uuid;
-- All existing published objects are still immutable revision1. The original
-- reviewed audience is the only valid backfill; no current follower roster copy.
UPDATE private.saker_publication_comments c SET disclosure_audience=o.audience
 FROM private.saker_publication_operations o WHERE o.post_id=c.post_id;
UPDATE private.saker_publication_reactions r SET disclosure_audience=o.audience,disclosure_owner_id=o.owner_id
 FROM private.saker_publication_operations o WHERE o.post_id=r.post_id;
-- Orphaned reaction receipts intentionally remain recoverable. A NULL cap owner
-- denies all live disclosure and never guesses a deleted target's authority.
COMMENT ON COLUMN private.saker_publication_comments.disclosure_audience IS
 'Immutable creation-policy ceiling under the post owner, intersected with current visibility. Replies inherit the parent ceiling even after parent FK erasure.';
COMMENT ON COLUMN private.saker_publication_reactions.disclosure_audience IS
 'Immutable event-policy ceiling; post-owner edits cannot broaden an independent reactor disclosure.';
COMMENT ON COLUMN private.saker_publication_reactions.disclosure_owner_id IS
 'Original post policy owner, retained without a target FK. NULL legacy orphan fails closed for live reads; own receipts/Undo remain available.';

CREATE FUNCTION private.saker_publication_narrow_audience(p_left text,p_right text)
RETURNS text LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN p_left NOT IN ('private','followers','public') OR p_right NOT IN ('private','followers','public') OR p_left IS NULL OR p_right IS NULL THEN NULL
 WHEN p_left='private' OR p_right='private' THEN 'private'
 WHEN p_left='followers' OR p_right='followers' THEN 'followers' ELSE 'public' END;
$$;
CREATE FUNCTION private.saker_publication_stamp_comment_audience()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE audience text;parent_audience text;
BEGIN
 IF TG_OP IS DISTINCT FROM 'INSERT' OR TG_TABLE_SCHEMA IS DISTINCT FROM 'private' OR TG_TABLE_NAME IS DISTINCT FROM 'saker_publication_comments' THEN RAISE EXCEPTION 'Comment trigger target required' USING ERRCODE='42501';END IF;
 SELECT o.audience INTO audience FROM private.saker_publication_operations o
 WHERE o.post_id=NEW.post_id AND o.state='published' AND o.consent_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible';
 IF NOT FOUND OR NEW.requested_parent_id IS DISTINCT FROM NEW.parent_comment_id THEN
  RAISE EXCEPTION 'Publication target unavailable' USING ERRCODE='P0002';END IF;
 IF NEW.parent_comment_id IS NOT NULL THEN
  SELECT p.disclosure_audience INTO parent_audience FROM private.saker_publication_comments p
  WHERE p.post_id=NEW.post_id AND p.comment_id=NEW.parent_comment_id AND p.deleted_at IS NULL
   AND private.saker_publication_comment_view(NEW.author_id,p.post_id,p.comment_id) IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Parent comment unavailable' USING ERRCODE='P0002';END IF;
  audience:=private.saker_publication_narrow_audience(audience,parent_audience);
 END IF;
 NEW.disclosure_audience:=audience;RETURN NEW;
END $$;
CREATE TRIGGER saker_publication_comment_audience BEFORE INSERT ON private.saker_publication_comments
 FOR EACH ROW EXECUTE FUNCTION private.saker_publication_stamp_comment_audience();
CREATE FUNCTION private.saker_publication_stamp_reaction_audience()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE audience text;post_owner uuid;comment_audience text;
BEGIN
 IF TG_OP IS DISTINCT FROM 'INSERT' OR TG_TABLE_SCHEMA IS DISTINCT FROM 'private' OR TG_TABLE_NAME IS DISTINCT FROM 'saker_publication_reactions' THEN RAISE EXCEPTION 'Reaction trigger target required' USING ERRCODE='42501';END IF;
 SELECT o.audience,o.owner_id INTO audience,post_owner FROM private.saker_publication_operations o
 WHERE o.post_id=NEW.post_id AND o.state='published' AND o.consent_revision=1 AND o.withdrawn_at IS NULL AND o.moderation_state='visible';
 IF NOT FOUND THEN RAISE EXCEPTION 'Publication target unavailable' USING ERRCODE='P0002';END IF;
 IF NEW.comment_id IS NOT NULL THEN
  SELECT c.disclosure_audience INTO comment_audience FROM private.saker_publication_comments c
  WHERE c.post_id=NEW.post_id AND c.comment_id=NEW.comment_id AND c.deleted_at IS NULL
   AND private.saker_publication_comment_view(NEW.owner_id,c.post_id,c.comment_id) IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
  audience:=private.saker_publication_narrow_audience(audience,comment_audience);
 END IF;
 NEW.disclosure_audience:=audience;NEW.disclosure_owner_id:=post_owner;RETURN NEW;
END $$;
CREATE TRIGGER saker_publication_reaction_audience BEFORE INSERT ON private.saker_publication_reactions
 FOR EACH ROW EXECUTE FUNCTION private.saker_publication_stamp_reaction_audience();

CREATE OR REPLACE FUNCTION private.saker_publication_comment_view(p_viewer uuid,p_post uuid,p_comment uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('comment_read_version',1,'post_id',c.post_id,'comment_id',c.comment_id,'actor_id',CASE WHEN c.deleted_at IS NULL THEN a.actor_id END,'parent_comment_id',c.parent_comment_id,'body',c.body,'state',CASE WHEN c.deleted_at IS NULL THEN 'visible' ELSE 'deleted' END,'created_at',to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'can_delete',c.author_id=p_viewer)
 FROM private.saker_publication_comments c JOIN private.saker_publication_actors a ON a.owner_id=c.author_id
 JOIN private.saker_publication_operations o ON o.post_id=c.post_id
 WHERE c.post_id=p_post AND c.comment_id=p_comment AND c.moderation_state='visible'
 AND private.saker_publication_visible(p_viewer,c.author_id,'public')
 AND private.saker_publication_visible(p_viewer,o.owner_id,c.disclosure_audience)
 AND (c.parent_comment_id IS NULL OR EXISTS(SELECT 1 FROM private.saker_publication_comments parent
   WHERE parent.post_id=c.post_id AND parent.comment_id=c.parent_comment_id AND parent.moderation_state='visible'
    AND private.saker_publication_visible(p_viewer,parent.author_id,'public')
    AND private.saker_publication_visible(p_viewer,o.owner_id,parent.disclosure_audience)));
$$;
CREATE FUNCTION private.saker_publication_reaction_audience_visible(p_viewer uuid,p_reaction uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM private.saker_publication_reactions r
 JOIN private.saker_publication_operations o ON o.post_id=r.post_id AND o.owner_id=r.disclosure_owner_id
 WHERE r.reaction_id=p_reaction AND private.saker_publication_visible(p_viewer,o.owner_id,r.disclosure_audience));
$$;
CREATE OR REPLACE FUNCTION public.saker_publication_engagement(p_owner uuid,p_session uuid,p_post uuid,p_comment uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE total bigint;own_reaction uuid;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL THEN RAISE EXCEPTION 'Invalid engagement target' USING ERRCODE='22023';END IF;
 PERFORM 1 FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT private.saker_publication_engagement_available(p_owner,p_post,p_comment) THEN RAISE EXCEPTION 'Publication target unavailable' USING ERRCODE='P0002';END IF;
 SELECT count(*),max(CASE WHEN r.owner_id=p_owner THEN r.reaction_id::text END)::uuid INTO total,own_reaction
 FROM private.saker_publication_reactions r
 JOIN private.saker_publication_operations o ON o.post_id=r.post_id AND o.owner_id=r.disclosure_owner_id
 WHERE r.post_id=p_post AND r.comment_id IS NOT DISTINCT FROM p_comment
 AND r.undone_at IS NULL AND private.saker_publication_visible(p_owner,r.owner_id,'public')
 AND (r.owner_id=p_owner OR private.saker_publication_reaction_audience_visible(p_owner,r.reaction_id));
 RETURN jsonb_build_object('engagement_version',1,'post_id',p_post,'comment_id',p_comment,'like_count',total,'liked_by_me',own_reaction IS NOT NULL,'my_reaction_id',own_reaction);
END $$;
CREATE OR REPLACE FUNCTION private.saker_publication_notification_view(p_owner uuid,p_notification uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('publication_notification_version',1,'notification_id',n.notification_id,'kind',n.kind,'actor_id',a.actor_id,'post_id',n.post_id,'comment_id',n.comment_id,'created_at',to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'read_at',CASE WHEN n.read_at IS NOT NULL THEN to_char(n.read_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)
 FROM private.saker_publication_notifications n JOIN private.saker_publication_actors a ON a.owner_id=n.author_id
 WHERE n.recipient_id=p_owner AND n.notification_id=p_notification AND private.saker_publication_visible(p_owner,n.author_id,'public') AND private.saker_publication_engagement_available(p_owner,n.post_id,n.comment_id)
 AND ((n.reaction_id IS NOT NULL AND EXISTS(SELECT 1 FROM private.saker_publication_reactions r WHERE r.reaction_id=n.reaction_id AND r.owner_id=n.author_id AND r.post_id=n.post_id AND r.comment_id IS NOT DISTINCT FROM n.comment_id AND r.undone_at IS NULL AND private.saker_publication_reaction_audience_visible(p_owner,r.reaction_id))) OR
      (n.source_comment_id IS NOT NULL AND EXISTS(SELECT 1 FROM private.saker_publication_comments c WHERE c.comment_id=n.source_comment_id AND c.post_id=n.post_id AND c.author_id=n.author_id AND c.deleted_at IS NULL)));
$$;
REVOKE ALL ON FUNCTION private.saker_publication_narrow_audience(text,text),
 private.saker_publication_stamp_comment_audience(),private.saker_publication_stamp_reaction_audience(),
 private.saker_publication_reaction_audience_visible(uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
REVOKE ALL ON FUNCTION public.saker_publication_engagement(uuid,uuid,uuid,uuid)
 FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_engagement(uuid,uuid,uuid,uuid) TO saker_publication_executor;
NOTIFY pgrst,'reload schema';
COMMIT;
