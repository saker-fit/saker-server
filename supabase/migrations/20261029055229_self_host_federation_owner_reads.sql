-- Disposable-local owner-read candidate. Depends on the relationship and
-- dispatch forward migrations. No remote fetch, private-user hydration, avatar
-- delivery, issuer verification or new federation activation is introduced.
BEGIN;
DO $$BEGIN
 IF to_regclass('private.saker_federation_jobs')IS NULL OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='saker_federation_dispatch')THEN RAISE EXCEPTION 'Federation dispatch prerequisite required' USING ERRCODE='55000';END IF;
END $$;
CREATE TABLE private.saker_federation_peer_cards (
 actor_uri text PRIMARY KEY REFERENCES private.saker_federation_peers(actor_uri)ON DELETE CASCADE,
 canonical_origin text NOT NULL,
 instance_id uuid NOT NULL,
 key_epoch bigint NOT NULL CHECK(key_epoch BETWEEN 1 AND 9007199254740991),
 key_sha256 text NOT NULL CHECK(key_sha256~'^[a-f0-9]{64}$'),
 discovery_sha256 text NOT NULL CHECK(discovery_sha256~'^[a-f0-9]{64}$'),
 handle text NOT NULL,
 display_name text NOT NULL,
 biography text NOT NULL,
 admitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(private.saker_federation_uri(actor_uri)AND canonical_origin=substring(actor_uri FROM '^(https?://[^/]+)')AND substring(actor_uri FROM '/federation/actors/([^/]+)$')IS NOT NULL AND substring(actor_uri FROM '/federation/actors/([^/]+)$')~'^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'AND actor_uri=canonical_origin||'/federation/actors/'||substring(actor_uri FROM '/federation/actors/([^/]+)$')),
 CHECK(private.saker_actor_card_validate(jsonb_build_object('actor_card_version',1,'handle',handle,'display_name',display_name,'biography',biography,'avatar',NULL)::text)IS NOT NULL)
);
ALTER TABLE private.saker_federation_peer_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_federation_peer_cards FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch;
COMMENT ON TABLE private.saker_federation_peer_cards IS 'SQL custody admission only, after strict WebFinger/actor origin, immutable instance and SPKI-key validation. discovery_sha256 is SHA256 of the exact admitted actor document bytes. Cache only these chosen public plain-text fields; no private profile/owner UUID, avatar fetch, evidence or official-verification assertion. New discovery refreshes this snapshot explicitly; no automatic network access.';
CREATE FUNCTION private.saker_federation_peer_card_view(p_actor text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('actor_uri',c.actor_uri,'canonical_origin',c.canonical_origin,'instance_id',c.instance_id,'key_epoch',c.key_epoch,'key_sha256',c.key_sha256,'discovery_sha256',c.discovery_sha256,'handle',c.handle,'display_name',c.display_name,'biography',c.biography)
 FROM private.saker_federation_peer_cards c JOIN private.saker_federation_peers p ON(p.actor_uri=c.actor_uri AND p.key_epoch=c.key_epoch AND p.key_sha256=c.key_sha256)
 JOIN private.saker_federation_settings s ON(s.singleton AND s.enabled)
 WHERE c.actor_uri=p_actor AND p.enabled;
$$;
CREATE FUNCTION private.saker_federation_owner_read_window(p_limit integer,p_before text)
RETURNS void LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$BEGIN
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR(p_before IS NOT NULL AND NOT private.saker_federation_uri(p_before))THEN RAISE EXCEPTION 'Invalid federation read window' USING ERRCODE='22023';END IF;
END $$;
CREATE FUNCTION private.saker_federation_owner_relationship_view(p_row private.saker_federation_relationships,p_home text,p_direction text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE f jsonb;peer text;BEGIN
 -- Validate stored operation content again before returning it. Never serialize
 -- a private table row wholesale or infer identity from a foreign UUID suffix.
 -- original_follow is deterministic PostgreSQL JSON text, not the original
 -- wire whitespace. Its closed semantic object is preserved for Accept/Undo.
 BEGIN f:=private.saker_federation_validate(p_row.original_follow::text);EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Stored federation relationship invalid' USING ERRCODE='XX000';END;
 IF f->>'type'IS DISTINCT FROM 'Follow' OR f->>'id'IS DISTINCT FROM p_row.follow_id OR p_row.state NOT IN('pending','accepted','rejected','revoked')OR p_row.revision NOT BETWEEN 1 AND 9007199254740991 THEN RAISE EXCEPTION 'Stored federation relationship invalid' USING ERRCODE='XX000';END IF;
 IF p_direction='outgoing' AND f->>'actor'=p_home THEN peer:=f->>'object';
 ELSIF p_direction='incoming'AND f->>'object'=p_home THEN peer:=f->>'actor';
 ELSE RAISE EXCEPTION 'Stored federation relationship realm invalid' USING ERRCODE='XX000';END IF;
 RETURN jsonb_build_object('follow_id',p_row.follow_id,'original_follow',f::text,'peer_actor',peer,'state',p_row.state,'revision',p_row.revision,'card',private.saker_federation_peer_card_view(peer));
END $$;
CREATE FUNCTION public.saker_federation_peer_cards(p_owner uuid,p_session uuid,p_limit integer DEFAULT 20,p_before text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;row record;card jsonb;result jsonb:='[]';seen integer:=0;cursor text;more boolean:=false;
BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 actor:=private.saker_federation_authorize(p_owner,p_session);
 PERFORM private.saker_federation_owner_read_window(p_limit,p_before);
 -- User consent-disable prevents sending, not reading already admitted public
 -- cards. Admin disable, peer disable and mismatched live key hide the cache.
 FOR row IN SELECT c.actor_uri,private.saker_federation_peer_card_view(c.actor_uri)AS card FROM private.saker_federation_peer_cards c JOIN private.saker_federation_peers p ON(p.actor_uri=c.actor_uri AND p.key_epoch=c.key_epoch AND p.key_sha256=c.key_sha256)
 JOIN private.saker_federation_settings s ON(s.singleton AND s.enabled)
 WHERE p.enabled AND(p_before IS NULL OR c.actor_uri COLLATE "C"<p_before COLLATE "C")ORDER BY c.actor_uri COLLATE "C" DESC LIMIT p_limit+1 LOOP
  seen:=seen+1;IF seen>p_limit THEN more:=true;EXIT;END IF;
  -- Project keys and chosen fields in the same SQL statement snapshot.
  card:=row.card;
  IF card IS NOT NULL THEN result:=result||jsonb_build_array(card);cursor:=row.actor_uri;END IF;
 END LOOP;
 RETURN jsonb_build_object('federation_owner_read_version',1,'actor_id',actor,'peers',result,'next_before',CASE WHEN more THEN cursor ELSE NULL END);
END $$;
CREATE FUNCTION public.saker_federation_relationships(p_owner uuid,p_session uuid,p_direction text,p_limit integer DEFAULT 20,p_before text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid;home text;row private.saker_federation_relationships;result jsonb:='[]';seen integer:=0;cursor text;more boolean:=false;
BEGIN
 SELECT canonical_origin INTO home FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 actor:=private.saker_federation_authorize(p_owner,p_session);
 PERFORM private.saker_federation_owner_read_window(p_limit,p_before);
 IF p_direction IS NULL OR p_direction NOT IN('incoming','outgoing')THEN RAISE EXCEPTION 'Invalid federation direction' USING ERRCODE='22023';END IF;
 home:=home||'/federation/actors/'||actor::text;
 -- This is the captured owner's server realm, not a remote user UUID lookup.
 -- The existing immutable canonical-instance contract remains authoritative;
 -- server moves/aliases are a separately gated protocol, not guessed here.
 FOR row IN SELECT r.* FROM private.saker_federation_relationships r WHERE r.local_actor=actor AND(p_before IS NULL OR r.follow_id COLLATE "C"<p_before COLLATE "C")
 AND((p_direction='outgoing'AND r.original_follow->>'actor'=home)OR(p_direction='incoming'AND r.original_follow->>'object'=home))
 ORDER BY r.follow_id COLLATE "C" DESC LIMIT p_limit+1 LOOP
  seen:=seen+1;IF seen>p_limit THEN more:=true;EXIT;END IF;
  result:=result||jsonb_build_array(private.saker_federation_owner_relationship_view(row,home,p_direction));cursor:=row.follow_id;
 END LOOP;
 -- Reads intentionally do not invoke federation_policy: disabled consent/admin
 -- and missing/stale peer cards must not hide this owner's retained tombstones.
 RETURN jsonb_build_object('federation_owner_read_version',1,'actor_id',actor,'direction',p_direction,'relationships',result,'next_before',CASE WHEN more THEN cursor ELSE NULL END);
END $$;
REVOKE ALL ON FUNCTION private.saker_federation_peer_card_view(text),private.saker_federation_owner_read_window(integer,text),private.saker_federation_owner_relationship_view(private.saker_federation_relationships,text,text)FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch;
REVOKE ALL ON FUNCTION public.saker_federation_peer_cards(uuid,uuid,integer,text),public.saker_federation_relationships(uuid,uuid,text,integer,text)FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch;
GRANT EXECUTE ON FUNCTION public.saker_federation_peer_cards(uuid,uuid,integer,text),public.saker_federation_relationships(uuid,uuid,text,integer,text)TO saker_federation_executor;
COMMENT ON FUNCTION public.saker_federation_peer_cards(uuid,uuid,integer,text)IS 'Verified home principal/live session only. Bounded default20/max50, descending C-collated full actor URI cursor; snapshots are chosen public assertions, not verified issuer identities.';
COMMENT ON FUNCTION public.saker_federation_relationships(uuid,uuid,text,integer,text)IS 'Verified home principal/live session only. Incoming/outgoing original Follow state with owner-scoped tombstones, full qualified peer identity, nullable current admitted card, default20/max50 descending full Follow-ID cursor.';
NOTIFY pgrst,'reload schema';
COMMIT;
