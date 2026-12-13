-- Three repairs the delivery design left open.
--
-- 1. Definitive cancellation. A saved owner command with no receipt could only be
--    retried: `unresolved` never proves it was not applied, because the first
--    attempt may still be in flight. A fence settles it. Both the cancellation and
--    every command that would record a receipt take one advisory lock per request,
--    so exactly one wins: the command applied, or the fence stands and that request
--    can never apply. A fence never touches a command that already applied.
--
-- 2. Host-process recovery. A leased job whose worker died stayed leased forever,
--    because lease expiry never authorizes takeover. The single host supervisor now
--    attests at startup that every earlier worker is dead, which settles each lease
--    from durable evidence: no permit proves nothing was sent; a permit may have
--    been used, so it stays uncertain and may retry the same immutable bytes.
--
-- 3. Erasure repair. Unresolved delivery uncertainty blocked account deletion with
--    no way out, so an erase whose tombstone delivery was uncertain stuck forever.
--    Uncertain tombstones now retry, and a repair record lets deletion proceed once
--    a delivered actor tombstone supersedes the uncertainty or retries run out. It
--    keeps only digests, because it deliberately outlives the erased account. It
--    never claims that a remote server erased anything.
BEGIN;
CREATE TABLE private.saker_federation_command_fences (
 local_actor uuid NOT NULL REFERENCES private.saker_publication_actors(actor_id)ON DELETE CASCADE,
 request_id uuid NOT NULL,
 kind text NOT NULL,
 fenced_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(local_actor,request_id)
);
CREATE TABLE private.saker_federation_delivery_repairs (
 lease_id uuid PRIMARY KEY,
 recipient_sha256 text NOT NULL CHECK(recipient_sha256~'^[a-f0-9]{64}$'),
 activity_sha256 text NOT NULL CHECK(activity_sha256~'^[a-f0-9]{64}$'),
 resolution text NOT NULL CHECK(resolution IN('superseded_by_later_delivery','superseded_by_delivered_actor_tombstone','undeliverable_after_retries')),
 repaired_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['command_fences','delivery_repairs']LOOP
  EXECUTE format('ALTER TABLE private.%I ENABLE ROW LEVEL SECURITY','saker_federation_'||t);
  EXECUTE format('REVOKE ALL ON private.%I FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch','saker_federation_'||t);
 END LOOP;
END $$;
COMMENT ON TABLE private.saker_federation_command_fences IS 'A cancelled request id. It can never apply. Cancelling an applied command returns its receipt and writes no fence.';
COMMENT ON TABLE private.saker_federation_delivery_repairs IS 'Why an uncertain delivery no longer blocks account deletion. Digests only: it outlives the erased account and is not evidence that any remote copy was erased.';

CREATE FUNCTION private.saker_federation_command_lock(p_actor uuid,p_request uuid)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT pg_advisory_xact_lock(hashtextextended('saker_federation_command:'||p_actor::text||':'||p_request::text,0))
$$;
-- The receipt of every owner command lands in one of these three tables in the
-- command's own transaction, so a refused insert rolls the whole command back.
CREATE FUNCTION private.saker_federation_command_fence_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE v_actor uuid;v_request uuid;BEGIN
 IF TG_TABLE_NAME='saker_federation_requests' THEN v_actor:=NEW.principal;v_request:=NEW.request_id;
 ELSIF TG_TABLE_NAME='saker_federation_consent_operations' THEN v_actor:=NEW.actor_id;v_request:=NEW.request_id;
 ELSE
  -- Outbound relationship activity: `<origin>/federation/activities/<request id>`.
  BEGIN
   v_actor:=substring(NEW.actor_uri FROM '/federation/actors/([0-9a-f-]{36})$')::uuid;
   v_request:=substring(NEW.activity_id FROM '/federation/activities/([0-9a-f-]{36})$')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN RETURN NEW;END;
  IF v_actor IS NULL OR v_request IS NULL OR NOT EXISTS(SELECT 1 FROM private.saker_publication_actors WHERE actor_id=v_actor)THEN RETURN NEW;END IF;
 END IF;
 PERFORM private.saker_federation_command_lock(v_actor,v_request);
 IF EXISTS(SELECT 1 FROM private.saker_federation_command_fences WHERE local_actor=v_actor AND request_id=v_request)THEN
  RAISE EXCEPTION 'Federation request was cancelled' USING ERRCODE='55006';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER saker_federation_command_fence_requests BEFORE INSERT ON private.saker_federation_requests FOR EACH ROW EXECUTE FUNCTION private.saker_federation_command_fence_guard();
CREATE TRIGGER saker_federation_command_fence_consent BEFORE INSERT ON private.saker_federation_consent_operations FOR EACH ROW EXECUTE FUNCTION private.saker_federation_command_fence_guard();
CREATE TRIGGER saker_federation_command_fence_activities BEFORE INSERT ON private.saker_federation_activities FOR EACH ROW EXECUTE FUNCTION private.saker_federation_command_fence_guard();

CREATE FUNCTION public.saker_federation_cancel_command(p_owner uuid,p_session uuid,p_kind text,p_request uuid,p_command text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_actor uuid;v_resolved jsonb;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 -- An erase is finished by retrying its recorded id, never abandoned.
 IF p_kind='erase' THEN RAISE EXCEPTION 'Erasure cannot be cancelled' USING ERRCODE='22023';END IF;
 -- A command in flight holds this lock from its receipt until it commits, so
 -- this read cannot miss one that is about to apply.
 PERFORM private.saker_federation_command_lock(v_actor,p_request);
 v_resolved:=public.saker_federation_resolve_command(p_owner,p_session,p_kind,p_request,p_command);
 IF v_resolved->>'state'='applied' THEN
  RETURN jsonb_build_object('federation_command_cancellation_version',1,'kind',p_kind,'request_id',p_request,'state','applied','receipt',v_resolved->'receipt');
 END IF;
 INSERT INTO private.saker_federation_command_fences(local_actor,request_id,kind)VALUES(v_actor,p_request,p_kind)ON CONFLICT(local_actor,request_id)DO NOTHING;
 RETURN jsonb_build_object('federation_command_cancellation_version',1,'kind',p_kind,'request_id',p_request,'state','cancelled','receipt',NULL);
END $$;

-- The caller attests, as the one host supervisor, that every other worker has
-- exited. No other caller may use this: a live worker's lease would be settled
-- under it. A later finish from a worker that was wrongly declared dead conflicts.
CREATE FUNCTION public.saker_federation_dispatch_recover(p_worker uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE l record;v_outcome text;v_unsent integer:=0;v_uncertain integer:=0;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 IF p_worker IS NULL THEN RAISE EXCEPTION 'Worker required' USING ERRCODE='22023';END IF;
 FOR l IN SELECT le.lease_id,le.job_id,j.cancel_requested,p.permit_id FROM private.saker_federation_leases le JOIN private.saker_federation_jobs j USING(job_id)LEFT JOIN private.saker_federation_permits p ON p.lease_id=le.lease_id
  WHERE le.terminal_outcome IS NULL AND le.worker_id<>p_worker ORDER BY le.job_id FOR UPDATE OF le,j LOOP
  v_outcome:=CASE WHEN l.permit_id IS NOT NULL THEN 'uncertain_prior_delivery' WHEN l.cancel_requested THEN 'cancelled_before_send' ELSE 'failed_before_send' END;
  UPDATE private.saker_federation_leases SET terminal_outcome=v_outcome,finished_at=clock_timestamp()WHERE lease_id=l.lease_id;
  UPDATE private.saker_federation_permits SET terminal_outcome=v_outcome WHERE lease_id=l.lease_id;
  UPDATE private.saker_federation_jobs SET state=v_outcome WHERE job_id=l.job_id AND current_lease=l.lease_id;
  IF l.permit_id IS NULL THEN v_unsent:=v_unsent+1;ELSE v_uncertain:=v_uncertain+1;END IF;
 END LOOP;
 RETURN jsonb_build_object('worker_id',p_worker,'settled_unsent',v_unsent,'settled_uncertain',v_uncertain);
END $$;

-- Jobs a joined worker may send again: same bytes, new lease, exponential wait.
CREATE FUNCTION public.saker_federation_dispatch_retryable(p_limit integer DEFAULT 16)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE v_rows jsonb;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 64 THEN RAISE EXCEPTION 'Invalid limit' USING ERRCODE='22023';END IF;
 SELECT COALESCE(jsonb_agg(jsonb_build_object('job_id',x.job_id,'last_permit',x.permit_id,'worker_id',x.worker_id)),'[]'::jsonb)INTO v_rows FROM(
  SELECT j.job_id,p.permit_id,l.worker_id FROM private.saker_federation_jobs j JOIN private.saker_federation_leases l ON l.lease_id=j.current_lease LEFT JOIN private.saker_federation_permits p ON p.lease_id=l.lease_id
  WHERE j.state IN('failed_before_send','uncertain_prior_delivery')AND NOT j.cancel_requested AND NOT l.cancel_requested AND j.attempts<8
   AND l.finished_at+LEAST(interval '30 seconds'*power(2,j.attempts-1),interval '15 minutes')<=clock_timestamp()
  ORDER BY l.finished_at,j.job_id LIMIT p_limit)x;
 RETURN v_rows;
END $$;

-- Erased actors only: what no later attempt can change stops blocking deletion.
CREATE FUNCTION public.saker_federation_dispatch_repair_erasures(p_limit integer DEFAULT 16)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$DECLARE t record;l record;v_resolution text;v_tombstone private.saker_federation_jobs;v_repaired integer:=0;BEGIN
 PERFORM private.saker_federation_dispatch_authorize();
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 64 THEN RAISE EXCEPTION 'Invalid limit' USING ERRCODE='22023';END IF;
 FOR t IN SELECT at.local_actor,at.activity_id FROM private.saker_federation_account_tombstones at
  WHERE EXISTS(SELECT 1 FROM private.saker_federation_leases le JOIN private.saker_federation_jobs jb USING(job_id)WHERE jb.local_actor=at.local_actor AND le.terminal_outcome='uncertain_prior_delivery'
   AND NOT EXISTS(SELECT 1 FROM private.saker_federation_delivery_repairs r WHERE r.lease_id=le.lease_id))
  ORDER BY at.created_at LIMIT p_limit LOOP
  FOR l IN SELECT le.lease_id,j.job_id,j.recipient_actor,j.activity_id,j.state,j.attempts,j.cancel_requested FROM private.saker_federation_leases le JOIN private.saker_federation_jobs j USING(job_id)
   WHERE j.local_actor=t.local_actor AND le.terminal_outcome='uncertain_prior_delivery' AND NOT EXISTS(SELECT 1 FROM private.saker_federation_delivery_repairs r WHERE r.lease_id=le.lease_id)FOR UPDATE OF le,j LOOP
   v_resolution:=NULL;
   IF l.state='delivered' THEN v_resolution:='superseded_by_later_delivery';
   ELSE
    SELECT * INTO v_tombstone FROM private.saker_federation_jobs WHERE local_actor=t.local_actor AND activity_id=t.activity_id AND recipient_actor=l.recipient_actor;
    IF v_tombstone.state='delivered' THEN v_resolution:='superseded_by_delivered_actor_tombstone';
    -- A job that can still retry, or an actor tombstone that can still arrive, may yet settle this.
    ELSIF NOT l.cancel_requested AND l.attempts<8 THEN CONTINUE;
    ELSIF v_tombstone.job_id IS NOT NULL AND v_tombstone.state IN('queued','leased')THEN CONTINUE;
    ELSIF v_tombstone.job_id IS NOT NULL AND v_tombstone.state IN('failed_before_send','uncertain_prior_delivery')AND NOT v_tombstone.cancel_requested AND v_tombstone.attempts<8 THEN CONTINUE;
    ELSE v_resolution:='undeliverable_after_retries';
    END IF;
   END IF;
   INSERT INTO private.saker_federation_delivery_repairs(lease_id,recipient_sha256,activity_sha256,resolution)
   VALUES(l.lease_id,encode(extensions.digest(convert_to(l.recipient_actor,'UTF8'),'sha256'),'hex'),encode(extensions.digest(convert_to(l.activity_id,'UTF8'),'sha256'),'hex'),v_resolution);
   v_repaired:=v_repaired+1;
  END LOOP;
 END LOOP;
 RETURN jsonb_build_object('repaired',v_repaired);
END $$;

-- The only change is that a repaired lease no longer blocks. Unjoined leases and
-- unrepaired uncertainty still do.
CREATE OR REPLACE FUNCTION private.saker_federation_dispatch_delete_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$DECLARE blocked boolean:=false;BEGIN
 IF TG_TABLE_NAME='saker_publication_actors' THEN
  SELECT EXISTS(SELECT 1 FROM private.saker_federation_jobs j JOIN private.saker_federation_leases l USING(job_id)WHERE j.local_actor=OLD.actor_id AND(l.terminal_outcome IS NULL OR(l.terminal_outcome='uncertain_prior_delivery' AND NOT EXISTS(SELECT 1 FROM private.saker_federation_delivery_repairs r WHERE r.lease_id=l.lease_id))))INTO blocked;
 ELSIF TG_TABLE_NAME='saker_federation_outbox' THEN
  SELECT EXISTS(SELECT 1 FROM private.saker_federation_jobs j JOIN private.saker_federation_leases l USING(job_id)WHERE(j.local_actor,j.activity_id,j.recipient_actor)=(OLD.local_actor,OLD.activity_id,OLD.recipient_actor)AND(l.terminal_outcome IS NULL OR(l.terminal_outcome='uncertain_prior_delivery' AND NOT EXISTS(SELECT 1 FROM private.saker_federation_delivery_repairs r WHERE r.lease_id=l.lease_id))))INTO blocked;
 ELSIF TG_TABLE_NAME='saker_federation_jobs' THEN
  SELECT EXISTS(SELECT 1 FROM private.saker_federation_leases l WHERE l.job_id=OLD.job_id AND(l.terminal_outcome IS NULL OR(l.terminal_outcome='uncertain_prior_delivery' AND NOT EXISTS(SELECT 1 FROM private.saker_federation_delivery_repairs r WHERE r.lease_id=l.lease_id))))INTO blocked;
 ELSIF TG_TABLE_NAME='saker_federation_leases' THEN
  blocked:=OLD.terminal_outcome IS NULL OR(OLD.terminal_outcome='uncertain_prior_delivery' AND NOT EXISTS(SELECT 1 FROM private.saker_federation_delivery_repairs r WHERE r.lease_id=OLD.lease_id));
 ELSIF TG_TABLE_NAME='saker_federation_permits' THEN
  blocked:=OLD.terminal_outcome IS NULL OR(OLD.terminal_outcome='uncertain_prior_delivery' AND NOT EXISTS(SELECT 1 FROM private.saker_federation_delivery_repairs r WHERE r.lease_id=OLD.lease_id));
 END IF;
 IF blocked THEN RAISE EXCEPTION 'Federation delivery join or uncertainty repair required before erasure' USING ERRCODE='55000';END IF;
 RETURN OLD;
END $$;

-- A tombstone that can still be delivered counts as pending, and so does uncertainty
-- not yet repaired, so `complete` now means deletion cannot be refused for delivery.
CREATE OR REPLACE FUNCTION public.saker_federation_erase_status(p_owner uuid,p_session uuid,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE v_actor uuid;v_pending bigint;v_delivered bigint;v_failed bigint;v_unrepaired bigint;BEGIN
 PERFORM 1 FROM private.saker_federation_settings WHERE singleton FOR SHARE;
 v_actor:=private.saker_federation_authorize(p_owner,p_session);
 IF NOT EXISTS(SELECT 1 FROM private.saker_federation_account_tombstones WHERE local_actor=v_actor AND request_id=p_request)THEN RAISE EXCEPTION 'Federation erasure unavailable' USING ERRCODE='P0002';END IF;
 SELECT count(*)FILTER(WHERE jb.state IN('queued','leased')OR(jb.state IN('failed_before_send','uncertain_prior_delivery')AND NOT jb.cancel_requested AND jb.attempts<8)),
  count(*)FILTER(WHERE jb.state='delivered'),
  count(*)FILTER(WHERE jb.state='cancelled_before_send' OR(jb.state IN('failed_before_send','uncertain_prior_delivery')AND(jb.cancel_requested OR jb.attempts>=8)))
 INTO v_pending,v_delivered,v_failed FROM private.saker_federation_jobs jb WHERE jb.local_actor=v_actor;
 SELECT count(*)INTO v_unrepaired FROM private.saker_federation_leases l JOIN private.saker_federation_jobs jb USING(job_id)WHERE jb.local_actor=v_actor AND(l.terminal_outcome IS NULL OR(l.terminal_outcome='uncertain_prior_delivery' AND NOT EXISTS(SELECT 1 FROM private.saker_federation_delivery_repairs r WHERE r.lease_id=l.lease_id)));
 RETURN jsonb_build_object('federation_version',1,'request_id',p_request,'actor_id',v_actor,'state',CASE WHEN v_pending=0 AND v_unrepaired=0 THEN 'complete' ELSE 'pending' END,'pending',GREATEST(v_pending,LEAST(v_unrepaired,1)),'delivered',v_delivered,'failed',v_failed);
END $$;

DO $$DECLARE f text;BEGIN
 FOREACH f IN ARRAY ARRAY['private.saker_federation_command_lock(uuid,uuid)','private.saker_federation_command_fence_guard()','public.saker_federation_cancel_command(uuid,uuid,text,uuid,text)','public.saker_federation_dispatch_recover(uuid)','public.saker_federation_dispatch_retryable(integer)','public.saker_federation_dispatch_repair_erasures(integer)']LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor,saker_federation_executor,saker_federation_dispatch',f);
 END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.saker_federation_cancel_command(uuid,uuid,text,uuid,text)TO saker_federation_executor;
GRANT EXECUTE ON FUNCTION public.saker_federation_dispatch_recover(uuid),public.saker_federation_dispatch_retryable(integer),public.saker_federation_dispatch_repair_erasures(integer)TO saker_federation_dispatch;
COMMIT;
