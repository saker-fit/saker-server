-- Public mode derives every actor's key from one operator seed, so an owner cannot
-- rotate alone and a leaked seed needs an operator procedure. The operator replaces the
-- seed and runs one command, which moves each actor whose stored key is not from that
-- seed to the next epoch. An interrupted run can simply be run again.
--
-- Same effects as an owner's rotation: the retired key stays in history for its grace
-- period, and the existing local-key trigger cancels that actor's queued deliveries.
BEGIN;
CREATE FUNCTION public.saker_federation_operator_keys(p_after uuid,p_limit integer DEFAULT 64)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_rows jsonb;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 256 THEN RAISE EXCEPTION 'Invalid limit' USING ERRCODE='22023';END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('actor_id',c.actor_id,'key_sha256',c.key_sha256,'key_epoch',c.key_epoch)ORDER BY c.actor_id),'[]'::jsonb)INTO v_rows FROM(
  SELECT k.actor_id,k.key_sha256,k.key_epoch FROM private.saker_federation_local_keys k
  WHERE k.enabled AND(p_after IS NULL OR k.actor_id>p_after)ORDER BY k.actor_id LIMIT p_limit)c;
 RETURN v_rows;
END $$;
CREATE FUNCTION public.saker_federation_operator_rotate_key(p_actor uuid,p_expected_epoch bigint,p_key_sha256 text,p_public_key_pem text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_key private.saker_federation_local_keys;v_home text;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 SELECT canonical_origin INTO v_home FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 IF p_key_sha256 IS NULL OR p_key_sha256!~'^[a-f0-9]{64}$' OR p_public_key_pem IS NULL OR private.saker_federation_key_digest(p_public_key_pem)IS DISTINCT FROM p_key_sha256 THEN RAISE EXCEPTION 'Invalid federation key' USING ERRCODE='22023';END IF;
 SELECT * INTO v_key FROM private.saker_federation_local_keys WHERE actor_id=p_actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Local signing key unavailable' USING ERRCODE='P0002';END IF;
 -- Already moved by an earlier run, or by the owner: nothing to do.
 IF v_key.key_epoch IS DISTINCT FROM p_expected_epoch THEN RETURN jsonb_build_object('rotated',false,'key_epoch',v_key.key_epoch);END IF;
 -- Key material may never be reused.
 IF v_key.key_sha256=p_key_sha256 OR EXISTS(SELECT 1 FROM private.saker_federation_local_key_history h WHERE h.actor_id=p_actor AND h.key_sha256=p_key_sha256)THEN RAISE EXCEPTION 'Federation key reused' USING ERRCODE='23505';END IF;
 INSERT INTO private.saker_federation_local_key_history(actor_id,key_epoch,key_id,key_sha256,public_key_pem,retired_at)VALUES(p_actor,v_key.key_epoch,v_key.key_id,v_key.key_sha256,v_key.public_key_pem,clock_timestamp());
 -- Always the canonical id: an explicit `#key-<n>` may not be reused across epochs.
 UPDATE private.saker_federation_local_keys SET key_id=v_home||'/federation/actors/'||p_actor::text||'#main-key',key_sha256=p_key_sha256,public_key_pem=p_public_key_pem,key_epoch=v_key.key_epoch+1 WHERE actor_id=p_actor;
 RETURN jsonb_build_object('rotated',true,'key_epoch',v_key.key_epoch+1);
END $$;
DO $$DECLARE f text;BEGIN
 FOREACH f IN ARRAY ARRAY['public.saker_federation_operator_keys(uuid,integer)','public.saker_federation_operator_rotate_key(uuid,bigint,text,text)']LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch',f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO saker_federation_dispatch',f);
 END LOOP;
END $$;
COMMIT;
