-- The runtime half of federation: everything the two-server harness did by hand.
-- Nothing here turns federation on. `settings.enabled` stays false until the
-- operator's own runtime binds this server, which it does only under the explicit
-- SAKER_PUBLIC_FEDERATION setting. A server that never sets it behaves as before.
--
-- Discovery runs in the delivery process, not the API. An owner only queues a
-- request here; the process with public egress resolves it through the safe fetch
-- layer and admits what it verified. So the API keeps no outbound path, and a
-- request that a remote server answers slowly never holds an owner's connection.
BEGIN;
DO $$DECLARE c text;BEGIN
 SELECT conname INTO c FROM pg_constraint WHERE conrelid='private.saker_federation_settings'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%canonical_origin%~%';
 IF c IS NULL THEN RAISE EXCEPTION 'Federation settings origin constraint missing' USING ERRCODE='55000';END IF;
 EXECUTE format('ALTER TABLE private.saker_federation_settings DROP CONSTRAINT %I',c);
END $$;
-- HTTPS on the default port for a real host, or the fixture loopback range. Bare IP
-- literals and ports are refused, matching what actor identity accepts.
ALTER TABLE private.saker_federation_settings ADD CONSTRAINT saker_federation_settings_canonical_origin_check
 CHECK(canonical_origin ~ '^http://127[.]0[.]0[.]1:5[7-9][0-9]{3}$' OR canonical_origin ~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?([.][a-z0-9]([a-z0-9-]*[a-z0-9])?)*[.][a-z]([a-z0-9-]*[a-z0-9])?$');
ALTER TABLE private.saker_federation_peers
 ADD COLUMN last_discovered_at timestamptz,
 ADD COLUMN rediscover_requested_at timestamptz,
 ADD COLUMN rediscovery_attempted_at timestamptz;
-- The trigger cancels queued deliveries when a peer's authority changes. Noting when
-- a peer was checked changes nothing a delivery depends on, and a failed signature
-- must not be able to cancel them.
DROP TRIGGER saker_federation_dispatch_peer ON private.saker_federation_peers;
CREATE TRIGGER saker_federation_dispatch_peer AFTER UPDATE ON private.saker_federation_peers FOR EACH ROW
 WHEN(to_jsonb(OLD)-ARRAY['last_discovered_at','rediscover_requested_at','rediscovery_attempted_at'] IS DISTINCT FROM to_jsonb(NEW)-ARRAY['last_discovered_at','rediscover_requested_at','rediscovery_attempted_at'])
 EXECUTE FUNCTION private.saker_federation_cancel_authority();
CREATE TABLE private.saker_federation_discoveries (
 discovery_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 local_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 request_id uuid NOT NULL,
 target_origin text NOT NULL CHECK(octet_length(target_origin)<=512),
 target_handle text NOT NULL CHECK(target_handle~'^[a-z0-9][a-z0-9_]{1,29}$'),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN('queued','leased','admitted','refused')),
 lease_expires_at timestamptz,
 refusal text CHECK(refusal IS NULL OR refusal~'^[a-z_]{1,64}$'),
 actor_uri text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz,
 UNIQUE(local_actor,request_id)
);
CREATE INDEX saker_federation_discoveries_queue ON private.saker_federation_discoveries(state,created_at);
ALTER TABLE private.saker_federation_discoveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_federation_discoveries FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch;
COMMENT ON TABLE private.saker_federation_discoveries IS 'An owner''s request to find one remote handle. Resolved only by the delivery process, through the safe fetch layer.';

-- ---- Owner side.
CREATE FUNCTION public.saker_federation_request_discovery(p_owner uuid,p_session uuid,p_request uuid,p_origin text,p_handle text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_actor uuid;v_home text;v_row private.saker_federation_discoveries;BEGIN
 SELECT canonical_origin INTO v_home FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 PERFORM private.saker_federation_policy(v_actor);
 IF p_request IS NULL OR p_request::text!~'^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'
  OR p_handle IS NULL OR p_handle!~'^[a-z0-9][a-z0-9_]{1,29}$'
  OR p_origin IS NULL OR octet_length(p_origin)>512
  OR NOT(p_origin ~ '^http://127[.]0[.]0[.]1:5[7-9][0-9]{3}$' OR p_origin ~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?([.][a-z0-9]([a-z0-9-]*[a-z0-9])?)*[.][a-z]([a-z0-9-]*[a-z0-9])?$')
  OR p_origin=v_home THEN RAISE EXCEPTION 'Invalid federation discovery' USING ERRCODE='22023';END IF;
 SELECT * INTO v_row FROM private.saker_federation_discoveries WHERE local_actor=v_actor AND request_id=p_request;
 IF FOUND THEN
  IF v_row.target_origin IS DISTINCT FROM p_origin OR v_row.target_handle IS DISTINCT FROM p_handle THEN RAISE EXCEPTION 'Federation request conflict' USING ERRCODE='23505';END IF;
 ELSE
  -- A defederated origin is refused here, before any fetch can reach it.
  IF EXISTS(SELECT 1 FROM private.saker_federation_defederated_origins WHERE origin=p_origin)THEN RAISE EXCEPTION 'Federation origin refused' USING ERRCODE='42501';END IF;
  -- Every request is a fetch this server makes on the owner's word, so it is bounded.
  IF(SELECT count(*)FROM private.saker_federation_discoveries WHERE local_actor=v_actor AND created_at>clock_timestamp()-interval '1 hour')>=30 THEN RAISE EXCEPTION 'Federation discovery quota exceeded' USING ERRCODE='54000';END IF;
  INSERT INTO private.saker_federation_discoveries(local_actor,request_id,target_origin,target_handle)VALUES(v_actor,p_request,p_origin,p_handle)RETURNING * INTO v_row;
 END IF;
 RETURN private.saker_federation_discovery_view(v_row);
END $$;
CREATE FUNCTION private.saker_federation_discovery_view(p_row private.saker_federation_discoveries)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('federation_version',1,'request_id',p_row.request_id,'state',CASE WHEN p_row.state IN('queued','leased')THEN 'pending' ELSE p_row.state END,'refusal',p_row.refusal,'actor_uri',p_row.actor_uri)
$$;
CREATE FUNCTION public.saker_federation_discovery_status(p_owner uuid,p_session uuid,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_actor uuid;v_row private.saker_federation_discoveries;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 SELECT * INTO v_row FROM private.saker_federation_discoveries WHERE local_actor=v_actor AND request_id=p_request;
 IF NOT FOUND THEN RAISE EXCEPTION 'Federation discovery unavailable' USING ERRCODE='P0002';END IF;
 RETURN private.saker_federation_discovery_view(v_row);
END $$;

-- ---- Runtime side. Every function below answers only to the dispatch role.
-- Bound once. A different origin or instance is refused rather than rewritten,
-- because every stored actor and activity identifier names this origin.
CREATE FUNCTION public.saker_federation_runtime_bind(p_origin text,p_instance uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE s private.saker_federation_settings;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 SELECT * INTO s FROM private.saker_federation_settings WHERE singleton FOR UPDATE;
 IF(s.canonical_origin IS NOT NULL AND s.canonical_origin IS DISTINCT FROM p_origin)OR(s.instance_id IS NOT NULL AND s.instance_id IS DISTINCT FROM p_instance)THEN
  RAISE EXCEPTION 'Federation identity already bound' USING ERRCODE='23505';
 END IF;
 UPDATE private.saker_federation_settings SET canonical_origin=p_origin,instance_id=p_instance,enabled=true,epoch=CASE WHEN enabled THEN epoch ELSE epoch+1 END WHERE singleton RETURNING * INTO s;
 RETURN jsonb_build_object('canonical_origin',s.canonical_origin,'instance_id',s.instance_id,'enabled',s.enabled);
END $$;

-- Consent can precede the key: the key is generated in the delivery process, which
-- is the only place that holds key material. The private key never reaches SQL.
CREATE FUNCTION public.saker_federation_keys_needed(p_limit integer DEFAULT 16)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_rows jsonb;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 64 THEN RAISE EXCEPTION 'Invalid limit' USING ERRCODE='22023';END IF;
 SELECT COALESCE(jsonb_agg(c.actor_id),'[]'::jsonb)INTO v_rows FROM(
  SELECT co.actor_id FROM private.saker_federation_consent co
  WHERE co.enabled AND NOT EXISTS(SELECT 1 FROM private.saker_federation_local_keys k WHERE k.actor_id=co.actor_id)
  ORDER BY co.actor_id LIMIT p_limit)c;
 RETURN v_rows;
END $$;
CREATE FUNCTION public.saker_federation_provision_key(p_actor uuid,p_key_id text,p_key_sha256 text,p_public_key_pem text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_home text;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 SELECT canonical_origin INTO v_home FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 IF p_key_id IS DISTINCT FROM v_home||'/federation/actors/'||p_actor::text||'#main-key' OR private.saker_federation_key_digest(p_public_key_pem)IS DISTINCT FROM p_key_sha256 THEN RAISE EXCEPTION 'Invalid federation key' USING ERRCODE='22023';END IF;
 INSERT INTO private.saker_federation_local_keys(actor_id,key_id,key_sha256,public_key_pem,key_epoch,enabled)VALUES(p_actor,p_key_id,p_key_sha256,p_public_key_pem,1,true)ON CONFLICT(actor_id)DO NOTHING;
 RETURN jsonb_build_object('actor_id',p_actor,'key_id',p_key_id);
END $$;

CREATE FUNCTION public.saker_federation_discovery_claim(p_limit integer DEFAULT 8)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE d private.saker_federation_discoveries;v_rows jsonb:='[]'::jsonb;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 32 THEN RAISE EXCEPTION 'Invalid limit' USING ERRCODE='22023';END IF;
 -- A fetch reads and admits nothing until finish, so a dead worker's lease simply
 -- returns to the queue.
 FOR d IN SELECT * FROM private.saker_federation_discoveries WHERE state='queued' OR(state='leased' AND lease_expires_at<=clock_timestamp())ORDER BY created_at LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
  UPDATE private.saker_federation_discoveries SET state='leased',lease_expires_at=clock_timestamp()+interval '2 minutes' WHERE discovery_id=d.discovery_id;
  v_rows:=v_rows||jsonb_build_array(jsonb_build_object('discovery_id',d.discovery_id,'origin',d.target_origin,'handle',d.target_handle));
 END LOOP;
 RETURN v_rows;
END $$;

-- The one write path for remote keys at runtime. Caller has already fetched and
-- verified the document at the actor's own identity. A later key for a known actor
-- is rotation and follows the same epoch and history rule as refresh_peer.
CREATE FUNCTION private.saker_federation_admit_verified_peer(p_actor text,p_origin text,p_instance uuid,p_key_id text,p_key_sha256 text,p_public_key_pem text,p_key_epoch bigint,p_inbox text,p_discovery_sha256 text,p_handle text,p_display_name text,p_biography text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE v_peer private.saker_federation_peers;v_home text;BEGIN
 SELECT canonical_origin INTO v_home FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 IF p_origin=v_home OR private.saker_federation_origin(p_actor)IS DISTINCT FROM p_origin OR private.saker_federation_origin(p_inbox)IS DISTINCT FROM p_origin
  OR p_inbox IS DISTINCT FROM p_actor||'/inbox' OR NOT COALESCE(private.saker_federation_uri(p_actor),false)
  OR p_key_id IS NULL OR octet_length(p_key_id)NOT BETWEEN 1 AND 2048 OR p_key_epoch IS NULL OR p_key_epoch NOT BETWEEN 1 AND 9007199254740991
  OR p_discovery_sha256 IS NULL OR p_discovery_sha256!~'^[a-f0-9]{64}$'
  OR private.saker_federation_key_digest(p_public_key_pem)IS DISTINCT FROM p_key_sha256 THEN RAISE EXCEPTION 'Invalid peer admission' USING ERRCODE='22023';END IF;
 IF EXISTS(SELECT 1 FROM private.saker_federation_defederated_origins WHERE origin=p_origin)THEN RAISE EXCEPTION 'Federation origin refused' USING ERRCODE='42501';END IF;
 -- A second actor claiming an instance id another origin already uses is refused.
 IF EXISTS(SELECT 1 FROM private.saker_federation_peer_cards WHERE instance_id=p_instance AND canonical_origin<>p_origin)THEN RAISE EXCEPTION 'Federation instance conflict' USING ERRCODE='23505';END IF;
 SELECT * INTO v_peer FROM private.saker_federation_peers WHERE actor_uri=p_actor FOR UPDATE;
 IF NOT FOUND THEN
  INSERT INTO private.saker_federation_peers(actor_uri,inbox_uri,key_id,key_sha256,public_key_pem,key_epoch,enabled,last_discovered_at)VALUES(p_actor,p_inbox,p_key_id,p_key_sha256,p_public_key_pem,p_key_epoch,true,clock_timestamp());
  INSERT INTO private.saker_federation_peer_cards(actor_uri,canonical_origin,instance_id,key_epoch,key_sha256,discovery_sha256,handle,display_name,biography)VALUES(p_actor,p_origin,p_instance,p_key_epoch,p_key_sha256,p_discovery_sha256,p_handle,p_display_name,p_biography);
  RETURN;
 END IF;
 IF v_peer.key_sha256 IS DISTINCT FROM p_key_sha256 OR v_peer.key_id IS DISTINCT FROM p_key_id OR v_peer.key_epoch IS DISTINCT FROM p_key_epoch THEN
  IF p_key_epoch<=v_peer.key_epoch OR v_peer.key_sha256=p_key_sha256 OR EXISTS(SELECT 1 FROM private.saker_federation_peer_key_history h WHERE h.actor_uri=p_actor AND h.key_sha256=p_key_sha256)THEN RAISE EXCEPTION 'Peer key rotation conflict' USING ERRCODE='23505';END IF;
  INSERT INTO private.saker_federation_peer_key_history(actor_uri,key_epoch,key_id,key_sha256,public_key_pem,retired_at)VALUES(v_peer.actor_uri,v_peer.key_epoch,v_peer.key_id,v_peer.key_sha256,v_peer.public_key_pem,now());
  UPDATE private.saker_federation_peers SET key_id=p_key_id,key_sha256=p_key_sha256,public_key_pem=p_public_key_pem,key_epoch=p_key_epoch,inbox_uri=p_inbox WHERE actor_uri=p_actor;
 END IF;
 UPDATE private.saker_federation_peers SET last_discovered_at=clock_timestamp(),rediscover_requested_at=NULL WHERE actor_uri=p_actor;
 UPDATE private.saker_federation_peer_cards SET key_epoch=p_key_epoch,key_sha256=p_key_sha256,discovery_sha256=p_discovery_sha256,handle=p_handle,display_name=p_display_name,biography=p_biography WHERE actor_uri=p_actor;
END $$;

CREATE FUNCTION public.saker_federation_discovery_finish(p_discovery uuid,p_refusal text,p_peer jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE d private.saker_federation_discoveries;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 SELECT * INTO d FROM private.saker_federation_discoveries WHERE discovery_id=p_discovery AND state='leased' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Federation discovery unavailable' USING ERRCODE='P0002';END IF;
 IF(p_refusal IS NULL)=(p_peer IS NULL)THEN RAISE EXCEPTION 'Invalid discovery outcome' USING ERRCODE='22023';END IF;
 IF p_peer IS NOT NULL THEN
  IF p_peer->>'origin' IS DISTINCT FROM d.target_origin OR p_peer->>'handle' IS DISTINCT FROM d.target_handle THEN RAISE EXCEPTION 'Discovery answered a different target' USING ERRCODE='22023';END IF;
  BEGIN
   PERFORM private.saker_federation_admit_verified_peer(p_peer->>'actor_uri',p_peer->>'origin',(p_peer->>'instance_id')::uuid,p_peer->>'key_id',p_peer->>'key_sha256',p_peer->>'public_key_pem',(p_peer->>'key_epoch')::bigint,p_peer->>'inbox',p_peer->>'discovery_sha256',p_peer->>'handle',p_peer->>'display_name',COALESCE(p_peer->>'biography',''));
  EXCEPTION WHEN unique_violation OR insufficient_privilege OR check_violation OR not_null_violation OR invalid_parameter_value THEN
   UPDATE private.saker_federation_discoveries SET state='refused',refusal='peer_not_admitted',finished_at=clock_timestamp(),lease_expires_at=NULL WHERE discovery_id=p_discovery;
   RETURN jsonb_build_object('state','refused');
  END;
  UPDATE private.saker_federation_discoveries SET state='admitted',actor_uri=p_peer->>'actor_uri',finished_at=clock_timestamp(),lease_expires_at=NULL WHERE discovery_id=p_discovery;
  RETURN jsonb_build_object('state','admitted');
 END IF;
 UPDATE private.saker_federation_discoveries SET state='refused',refusal=p_refusal,finished_at=clock_timestamp(),lease_expires_at=NULL WHERE discovery_id=p_discovery;
 RETURN jsonb_build_object('state','refused');
END $$;

-- Rediscovery: stale peers, and peers an inbound signature just failed against.
CREATE FUNCTION public.saker_federation_rediscovery_claim(p_limit integer DEFAULT 8,p_stale_seconds integer DEFAULT 86400)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_rows jsonb:='[]'::jsonb;r record;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 32 OR p_stale_seconds IS NULL OR p_stale_seconds NOT BETWEEN 60 AND 2592000 THEN RAISE EXCEPTION 'Invalid limit' USING ERRCODE='22023';END IF;
 FOR r IN SELECT p.actor_uri,c.canonical_origin,c.instance_id,c.handle FROM private.saker_federation_peers p JOIN private.saker_federation_peer_cards c USING(actor_uri)
  WHERE p.enabled AND(p.rediscovery_attempted_at IS NULL OR p.rediscovery_attempted_at<clock_timestamp()-interval '5 minutes')
   AND(p.rediscover_requested_at IS NOT NULL OR p.last_discovered_at IS NULL OR p.last_discovered_at<clock_timestamp()-make_interval(secs=>p_stale_seconds))
  ORDER BY p.rediscover_requested_at NULLS LAST,p.last_discovered_at NULLS FIRST LIMIT p_limit FOR UPDATE OF p SKIP LOCKED LOOP
  UPDATE private.saker_federation_peers SET rediscovery_attempted_at=clock_timestamp()WHERE actor_uri=r.actor_uri;
  v_rows:=v_rows||jsonb_build_array(jsonb_build_object('actor_uri',r.actor_uri,'origin',r.canonical_origin,'instance_id',r.instance_id,'handle',r.handle));
 END LOOP;
 RETURN v_rows;
END $$;
CREATE FUNCTION public.saker_federation_rediscovery_finish(p_peer jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 PERFORM 1 FROM private.saker_federation_peers WHERE actor_uri=p_peer->>'actor_uri';
 IF NOT FOUND THEN RAISE EXCEPTION 'Peer unavailable' USING ERRCODE='P0002';END IF;
 PERFORM private.saker_federation_admit_verified_peer(p_peer->>'actor_uri',p_peer->>'origin',(p_peer->>'instance_id')::uuid,p_peer->>'key_id',p_peer->>'key_sha256',p_peer->>'public_key_pem',(p_peer->>'key_epoch')::bigint,p_peer->>'inbox',p_peer->>'discovery_sha256',p_peer->>'handle',p_peer->>'display_name',COALESCE(p_peer->>'biography',''));
 RETURN jsonb_build_object('actor_uri',p_peer->>'actor_uri');
END $$;
-- Bounded by the attempt window above, so a forged inbound request can ask for at
-- most one fetch per peer per window, and only of a peer already admitted.
CREATE FUNCTION public.saker_federation_request_rediscovery(p_actor text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$BEGIN
 PERFORM private.saker_federation_executor();
 UPDATE private.saker_federation_peers SET rediscover_requested_at=clock_timestamp()WHERE actor_uri=p_actor AND enabled AND rediscover_requested_at IS NULL;
END $$;

DO $$DECLARE f text;BEGIN
 FOREACH f IN ARRAY ARRAY['public.saker_federation_request_discovery(uuid,uuid,uuid,text,text)','public.saker_federation_discovery_status(uuid,uuid,uuid)','private.saker_federation_discovery_view(private.saker_federation_discoveries)','public.saker_federation_runtime_bind(text,uuid)','public.saker_federation_keys_needed(integer)','public.saker_federation_provision_key(uuid,text,text,text)','public.saker_federation_discovery_claim(integer)','private.saker_federation_admit_verified_peer(text,text,uuid,text,text,text,bigint,text,text,text,text,text)','public.saker_federation_discovery_finish(uuid,text,jsonb)','public.saker_federation_rediscovery_claim(integer,integer)','public.saker_federation_rediscovery_finish(jsonb)','public.saker_federation_request_rediscovery(text)']LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.saker_federation_request_discovery(uuid,uuid,uuid,text,text),public.saker_federation_discovery_status(uuid,uuid,uuid),public.saker_federation_request_rediscovery(text)TO saker_federation_executor;
GRANT EXECUTE ON FUNCTION public.saker_federation_runtime_bind(text,uuid),public.saker_federation_keys_needed(integer),public.saker_federation_provision_key(uuid,text,text,text),public.saker_federation_discovery_claim(integer),public.saker_federation_discovery_finish(uuid,text,jsonb),public.saker_federation_rediscovery_claim(integer,integer),public.saker_federation_rediscovery_finish(jsonb)TO saker_federation_dispatch;
COMMIT;
