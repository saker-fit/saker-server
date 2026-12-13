-- Forward extension for the guarded local synthetic publication contract.
-- Exact currently visible root context without leaking the erased original parent.
BEGIN;
CREATE FUNCTION public.saker_publication_comment_root(p_owner uuid,p_session uuid,p_post uuid,p_comment uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE publication private.saker_publication_operations;source private.saker_publication_comments;root jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_post IS NULL OR p_comment IS NULL THEN RAISE EXCEPTION 'Invalid comment root request' USING ERRCODE='22023';END IF;
 SELECT * INTO publication FROM private.saker_publication_operations WHERE post_id=p_post FOR SHARE;
 IF NOT FOUND OR publication.state<>'published' OR publication.consent_revision<>1 OR publication.withdrawn_at IS NOT NULL OR NOT private.saker_publication_visible(p_owner,publication.owner_id,publication.audience) THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO source FROM private.saker_publication_comments WHERE post_id=p_post AND comment_id=p_comment;
 IF NOT FOUND OR private.saker_publication_comment_view(p_owner,p_post,p_comment) IS NULL THEN RAISE EXCEPTION 'Comment unavailable' USING ERRCODE='P0002';END IF;
 IF source.requested_parent_id IS NULL THEN root:=private.saker_publication_comment_view(p_owner,p_post,p_comment);
 ELSE root:=private.saker_publication_comment_view(p_owner,p_post,source.requested_parent_id);END IF;
 -- A physically erased root cannot turn a surviving reply into a new root.
 -- Return no original erased UUID/actor/body; root tombstones may be displayed
 -- while present, with reply admission still independently checked by create.
 RETURN jsonb_build_object('comment_root_version',1,'post_id',p_post,'comment_id',p_comment,'state',CASE WHEN root IS NULL THEN 'unavailable' ELSE 'available' END,'root',root);
END $$;
REVOKE ALL ON FUNCTION public.saker_publication_comment_root(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_comment_root(uuid,uuid,uuid,uuid) TO saker_publication_executor;
NOTIFY pgrst,'reload schema';
COMMIT;
