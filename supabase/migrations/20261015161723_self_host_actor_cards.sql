-- Local synthetic chosen actor cards. No legacy profile hydration, anonymous
-- discovery, federation activation, remote delivery or official-name authority.
BEGIN;
CREATE TABLE private.saker_actor_card_operations (
 owner_id uuid NOT NULL REFERENCES private.saker_publication_actors(owner_id) ON DELETE CASCADE,
 operation_id uuid NOT NULL,
 expected_revision integer NOT NULL CHECK(expected_revision BETWEEN 0 AND 999999),
 review_json text NOT NULL CHECK(octet_length(review_json)BETWEEN 1 AND 8192),
 review_sha256 text NOT NULL CHECK(review_sha256~'^[a-f0-9]{64}$'),
 state text NOT NULL DEFAULT 'prepared' CHECK(state IN('prepared','published')),
 revision integer,
 published_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,operation_id),
 CHECK((state='prepared' AND revision IS NULL AND published_at IS NULL)OR
 (state='published' AND revision IS NOT DISTINCT FROM expected_revision+1 AND published_at IS NOT NULL))
);
CREATE TABLE private.saker_actor_card_heads (
 owner_id uuid PRIMARY KEY REFERENCES private.saker_publication_actors(owner_id) ON DELETE CASCADE,
 revision integer NOT NULL DEFAULT 0 CHECK(revision BETWEEN 0 AND 1000000),
 state text NOT NULL DEFAULT 'absent' CHECK(state IN('absent','published','withdrawn')),
 operation_id uuid,
 updated_at timestamptz,
 FOREIGN KEY(owner_id,operation_id)REFERENCES private.saker_actor_card_operations(owner_id,operation_id),
 CHECK((state='absent' AND revision=0 AND operation_id IS NULL AND updated_at IS NULL)OR
 (state='published' AND revision>0 AND operation_id IS NOT NULL AND updated_at IS NOT NULL)OR
 (state='withdrawn' AND revision>0 AND operation_id IS NULL AND updated_at IS NOT NULL))
);
CREATE TABLE private.saker_actor_card_assets (
 asset_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL,
 operation_id uuid NOT NULL,
 width integer NOT NULL CHECK(width BETWEEN 1 AND 1200),
 height integer NOT NULL CHECK(height BETWEEN 1 AND 1200),
 byte_length integer NOT NULL CHECK(byte_length BETWEEN 1 AND 8388608),
 sha256 text NOT NULL CHECK(sha256~'^[a-f0-9]{64}$'),
 image_bytes bytea,
 UNIQUE(owner_id,operation_id),
 FOREIGN KEY(owner_id,operation_id)REFERENCES private.saker_actor_card_operations(owner_id,operation_id)ON DELETE CASCADE,
 CHECK(image_bytes IS NULL OR(octet_length(image_bytes)=byte_length AND encode(extensions.digest(image_bytes,'sha256'),'hex')=sha256))
);
CREATE TABLE private.saker_actor_card_handles (
 handle text PRIMARY KEY CHECK(handle~'^[a-z0-9][a-z0-9_]{1,29}$'),
 owner_id uuid NOT NULL REFERENCES private.saker_publication_actors(owner_id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX saker_actor_card_handles_owner ON private.saker_actor_card_handles(owner_id);
CREATE TABLE private.saker_actor_card_withdrawals (
 owner_id uuid NOT NULL REFERENCES private.saker_publication_actors(owner_id) ON DELETE CASCADE,
 request_id uuid NOT NULL,
 expected_revision integer NOT NULL CHECK(expected_revision BETWEEN 1 AND 999999),
 expected_operation uuid NOT NULL,
 revision integer NOT NULL CHECK(revision=expected_revision+1),
 withdrawn_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(owner_id,request_id)
);
ALTER TABLE private.saker_actor_card_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.saker_actor_card_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.saker_actor_card_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.saker_actor_card_handles ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.saker_actor_card_withdrawals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_actor_card_operations,private.saker_actor_card_heads,private.saker_actor_card_assets,private.saker_actor_card_handles,private.saker_actor_card_withdrawals FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
COMMENT ON TABLE private.saker_actor_card_operations IS 'Separately reviewed chosen card bytes and immutable owner operation receipts. Never private profile hydration or federation enablement.';
COMMENT ON TABLE private.saker_actor_card_handles IS 'Home-server canonical chosen handles claimed only at commit; previous claims remain with the same actor until account erasure. UUID is identity, spelling is not verification.';
COMMENT ON TABLE private.saker_actor_card_assets IS 'New transformed avatar bytes and issued IDs. Recipient reads require the exact current card revision; historical owner ACKs confer no read grant.';
CREATE FUNCTION private.saker_actor_card_validate(p_text text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE original json;j jsonb;a jsonb;k text;
BEGIN
 IF p_text IS NULL OR octet_length(p_text)NOT BETWEEN 1 AND 8192 THEN RAISE EXCEPTION 'Invalid actor card review' USING ERRCODE='22023';END IF;
 original:=p_text::json;
 IF NOT private.saker_publication_unique_json(original)THEN RAISE EXCEPTION 'Invalid actor card review' USING ERRCODE='22023';END IF;
 j:=original::jsonb;
 IF jsonb_typeof(j)IS DISTINCT FROM 'object' OR NOT j?&ARRAY['actor_card_version','handle','display_name','biography','avatar']OR j-ARRAY['actor_card_version','handle','display_name','biography','avatar']<>'{}'::jsonb OR j->'actor_card_version'IS DISTINCT FROM '1'::jsonb THEN RAISE EXCEPTION 'Invalid actor card review' USING ERRCODE='22023';END IF;
 IF jsonb_typeof(j->'handle')IS DISTINCT FROM 'string'OR j->>'handle'!~'^[a-z0-9][a-z0-9_]{1,29}$' THEN RAISE EXCEPTION 'Invalid actor handle' USING ERRCODE='22023';END IF;
 FOREACH k IN ARRAY ARRAY['display_name','biography']LOOP
  IF jsonb_typeof(j->k)IS DISTINCT FROM 'string'OR j->>k IS DISTINCT FROM btrim(j->>k,E' \t\r\n')OR char_length(j->>k)>(CASE WHEN k='display_name'THEN 80 ELSE 500 END) OR octet_length(j->>k)>(CASE WHEN k='display_name'THEN 320 ELSE 2000 END) OR j->>k~U&'[\007F-\009F\202A-\202E\2066-\2069]' THEN RAISE EXCEPTION 'Invalid actor card text' USING ERRCODE='22023';END IF;
  IF k='display_name'AND(char_length(j->>k)=0 OR j->>k~'[[:cntrl:]]')OR k='biography'AND translate(j->>k,E'\t\n\r','')~'[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid actor card text' USING ERRCODE='22023';END IF;
 END LOOP;
 IF j->'avatar'IS DISTINCT FROM 'null'::jsonb THEN
  a:=j->'avatar';
  IF jsonb_typeof(a)IS DISTINCT FROM 'object'OR NOT a?&ARRAY['mime_type','width','height','byte_length','sha256']OR a-ARRAY['mime_type','width','height','byte_length','sha256']<>'{}'::jsonb OR a->>'mime_type'IS DISTINCT FROM 'image/png' OR NOT private.saker_publication_number(a->'width',1200)OR NOT private.saker_publication_number(a->'height',1200)OR NOT private.saker_publication_number(a->'byte_length',8388608)OR(a->>'width')::numeric<1 OR(a->>'height')::numeric<1 OR(a->>'byte_length')::numeric<1 OR jsonb_typeof(a->'sha256')IS DISTINCT FROM 'string'OR a->>'sha256'!~'^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'Invalid actor avatar' USING ERRCODE='22023';END IF;
 END IF;
 RETURN j;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Invalid actor card review' USING ERRCODE='22023';
END $$;
REVOKE ALL ON FUNCTION private.saker_actor_card_validate(text)FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;

CREATE FUNCTION private.saker_actor_card_receipt(p_owner uuid,p_operation uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('actor_card_version',1,'operation_id',o.operation_id,'expected_revision',o.expected_revision,'review_sha256',o.review_sha256,'actor_id',a.actor_id,'state',o.state,'revision',o.revision,'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'avatar',
 (SELECT jsonb_build_object('asset_id',m.asset_id,'uploaded',m.image_bytes IS NOT NULL,'mime_type','image/png','width',m.width,'height',m.height,'byte_length',m.byte_length,'sha256',m.sha256)FROM private.saker_actor_card_assets m WHERE m.owner_id=o.owner_id AND m.operation_id=o.operation_id))
 FROM private.saker_actor_card_operations o JOIN private.saker_publication_actors a USING(owner_id)WHERE o.owner_id=p_owner AND o.operation_id=p_operation;
$$;
CREATE FUNCTION private.saker_actor_card_head(p_owner uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('actor_card_version',1,'actor_id',a.actor_id,'revision',COALESCE(h.revision,0),'state',COALESCE(h.state,'absent'),'operation_id',h.operation_id,'updated_at',to_char(h.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
 FROM(SELECT 1)singleton LEFT JOIN private.saker_publication_actors a ON a.owner_id=p_owner LEFT JOIN private.saker_actor_card_heads h ON h.owner_id=p_owner;
$$;
CREATE FUNCTION public.saker_actor_card_current(p_owner uuid,p_session uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 RETURN private.saker_actor_card_head(p_owner);
END $$;
CREATE FUNCTION public.saker_actor_card_prepare(p_owner uuid,p_session uuid,p_operation uuid,p_expected_revision integer,p_review text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE reviewed jsonb;prior private.saker_actor_card_operations;hash text;head_revision integer;avatar jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_operation IS NULL OR p_operation::text!~'^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'OR p_expected_revision IS NULL OR p_expected_revision NOT BETWEEN 0 AND 999999 THEN RAISE EXCEPTION 'Invalid actor card command' USING ERRCODE='22023';END IF;
 reviewed:=private.saker_actor_card_validate(p_review);hash:=encode(extensions.digest(convert_to(p_review,'UTF8'),'sha256'),'hex');
 INSERT INTO private.saker_publication_actors(owner_id)VALUES(p_owner)ON CONFLICT(owner_id)DO NOTHING;
 PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 SELECT * INTO prior FROM private.saker_actor_card_operations WHERE owner_id=p_owner AND operation_id=p_operation FOR UPDATE;
 IF FOUND THEN
  IF prior.expected_revision IS DISTINCT FROM p_expected_revision OR prior.review_json IS DISTINCT FROM p_review OR prior.review_sha256 IS DISTINCT FROM hash THEN RAISE EXCEPTION 'Actor card conflict' USING ERRCODE='P4002';END IF;
  RETURN private.saker_actor_card_receipt(p_owner,p_operation);
 END IF;
 INSERT INTO private.saker_actor_card_heads(owner_id)VALUES(p_owner)ON CONFLICT(owner_id)DO NOTHING;
 SELECT revision INTO head_revision FROM private.saker_actor_card_heads WHERE owner_id=p_owner FOR UPDATE;
 IF head_revision IS DISTINCT FROM p_expected_revision THEN RAISE EXCEPTION 'Actor card conflict' USING ERRCODE='P4002';END IF;
 avatar:=reviewed->'avatar';
 IF(SELECT count(*)FROM private.saker_actor_card_operations WHERE owner_id=p_owner)>=256 OR(SELECT count(*)FROM private.saker_actor_card_operations WHERE owner_id=p_owner AND state='prepared' AND expected_revision=head_revision)>=16 OR COALESCE((SELECT sum(byte_length)FROM private.saker_actor_card_assets WHERE owner_id=p_owner),0)+COALESCE((avatar->>'byte_length')::bigint,0)>67108864 THEN RAISE EXCEPTION 'Actor card quota exceeded' USING ERRCODE='54000';END IF;
 INSERT INTO private.saker_actor_card_operations(owner_id,operation_id,expected_revision,review_json,review_sha256)VALUES(p_owner,p_operation,p_expected_revision,p_review,hash);
 IF avatar IS DISTINCT FROM 'null'::jsonb THEN
  INSERT INTO private.saker_actor_card_assets(owner_id,operation_id,width,height,byte_length,sha256)VALUES(p_owner,p_operation,(avatar->>'width')::numeric::integer,(avatar->>'height')::numeric::integer,(avatar->>'byte_length')::numeric::integer,avatar->>'sha256');
 END IF;
 RETURN private.saker_actor_card_receipt(p_owner,p_operation);
END $$;
CREATE FUNCTION public.saker_actor_card_status(p_owner uuid,p_session uuid,p_operation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 result:=private.saker_actor_card_receipt(p_owner,p_operation);
 IF result IS NULL THEN RAISE EXCEPTION 'Actor card unavailable' USING ERRCODE='P0002';END IF;
 RETURN result;
END $$;
CREATE FUNCTION public.saker_actor_card_put_image(p_owner uuid,p_session uuid,p_operation uuid,p_image_hex text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE asset private.saker_actor_card_assets;bytes bytea;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 PERFORM 1 FROM private.saker_actor_card_operations WHERE owner_id=p_owner AND operation_id=p_operation FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Actor card unavailable' USING ERRCODE='P0002';END IF;
 SELECT * INTO asset FROM private.saker_actor_card_assets WHERE owner_id=p_owner AND operation_id=p_operation;
 IF NOT FOUND OR p_image_hex IS NULL OR length(p_image_hex)IS DISTINCT FROM asset.byte_length*2 OR p_image_hex!~'^[a-f0-9]+$' THEN RAISE EXCEPTION 'Invalid actor avatar' USING ERRCODE='22023';END IF;
 bytes:=decode(p_image_hex,'hex');
 IF encode(extensions.digest(bytes,'sha256'),'hex')IS DISTINCT FROM asset.sha256 OR(asset.image_bytes IS NOT NULL AND asset.image_bytes IS DISTINCT FROM bytes)THEN RAISE EXCEPTION 'Invalid actor avatar' USING ERRCODE='22023';END IF;
 UPDATE private.saker_actor_card_assets SET image_bytes=bytes WHERE asset_id=asset.asset_id AND image_bytes IS NULL;
 RETURN private.saker_actor_card_receipt(p_owner,p_operation);
END $$;
CREATE FUNCTION public.saker_actor_card_commit(p_owner uuid,p_session uuid,p_operation uuid,p_expected_revision integer,p_review text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE prior private.saker_actor_card_operations;head private.saker_actor_card_heads;handle_owner uuid;chosen_handle text;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 SELECT * INTO prior FROM private.saker_actor_card_operations WHERE owner_id=p_owner AND operation_id=p_operation FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Actor card unavailable' USING ERRCODE='P0002';END IF;
 IF prior.expected_revision IS DISTINCT FROM p_expected_revision OR prior.review_json IS DISTINCT FROM p_review THEN RAISE EXCEPTION 'Actor card conflict' USING ERRCODE='P4002';END IF;
 -- Original committed ACK precedes current-head/quota checks and never moves it.
 IF prior.state='published' THEN RETURN private.saker_actor_card_receipt(p_owner,p_operation);END IF;
 SELECT * INTO head FROM private.saker_actor_card_heads WHERE owner_id=p_owner FOR UPDATE;
 IF head.revision IS DISTINCT FROM p_expected_revision OR EXISTS(SELECT 1 FROM private.saker_actor_card_assets WHERE owner_id=p_owner AND operation_id=p_operation AND image_bytes IS NULL)THEN RAISE EXCEPTION 'Actor card conflict' USING ERRCODE='P4002';END IF;
 chosen_handle:=prior.review_json::jsonb->>'handle';
 SELECT owner_id INTO handle_owner FROM private.saker_actor_card_handles WHERE handle=chosen_handle;
 IF handle_owner IS NOT NULL AND handle_owner IS DISTINCT FROM p_owner THEN RAISE EXCEPTION 'Actor card conflict' USING ERRCODE='P4002';END IF;
 IF handle_owner IS NULL THEN
  IF(SELECT count(*)FROM private.saker_actor_card_handles WHERE owner_id=p_owner)>=32 THEN RAISE EXCEPTION 'Actor card quota exceeded' USING ERRCODE='54000';END IF;
  INSERT INTO private.saker_actor_card_handles(handle,owner_id)VALUES(chosen_handle,p_owner)ON CONFLICT(handle)DO NOTHING;
  SELECT owner_id INTO handle_owner FROM private.saker_actor_card_handles WHERE handle=chosen_handle;
  IF handle_owner IS DISTINCT FROM p_owner THEN RAISE EXCEPTION 'Actor card conflict' USING ERRCODE='P4002';END IF;
 END IF;
 UPDATE private.saker_actor_card_operations SET state='published',revision=p_expected_revision+1,published_at=now()WHERE owner_id=p_owner AND operation_id=p_operation;
 UPDATE private.saker_actor_card_heads SET state='published',revision=p_expected_revision+1,operation_id=p_operation,updated_at=now()WHERE owner_id=p_owner;
 RETURN private.saker_actor_card_receipt(p_owner,p_operation);
END $$;
CREATE FUNCTION private.saker_actor_card_withdrawal_receipt(p_owner uuid,p_request uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('actor_card_version',1,'request_id',w.request_id,'actor_id',a.actor_id,'expected_revision',w.expected_revision,'expected_operation_id',w.expected_operation,'revision',w.revision,'state','withdrawn','withdrawn_at',to_char(w.withdrawn_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))FROM private.saker_actor_card_withdrawals w JOIN private.saker_publication_actors a USING(owner_id)WHERE w.owner_id=p_owner AND w.request_id=p_request;
$$;
CREATE FUNCTION public.saker_actor_card_withdraw(p_owner uuid,p_session uuid,p_request uuid,p_expected_revision integer,p_expected_operation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE prior private.saker_actor_card_withdrawals;head private.saker_actor_card_heads;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_request IS NULL OR p_request::text!~'^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$'OR p_expected_revision IS NULL OR p_expected_revision NOT BETWEEN 1 AND 999999 OR p_expected_operation IS NULL THEN RAISE EXCEPTION 'Invalid actor card withdrawal' USING ERRCODE='22023';END IF;
 PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
 SELECT * INTO prior FROM private.saker_actor_card_withdrawals WHERE owner_id=p_owner AND request_id=p_request;
 IF FOUND THEN
  IF prior.expected_revision IS DISTINCT FROM p_expected_revision OR prior.expected_operation IS DISTINCT FROM p_expected_operation THEN RAISE EXCEPTION 'Actor card conflict' USING ERRCODE='P4002';END IF;
  RETURN private.saker_actor_card_withdrawal_receipt(p_owner,p_request);
 END IF;
 SELECT * INTO head FROM private.saker_actor_card_heads WHERE owner_id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Actor card unavailable' USING ERRCODE='P0002';END IF;
 IF head.revision IS DISTINCT FROM p_expected_revision OR head.operation_id IS DISTINCT FROM p_expected_operation OR head.state IS DISTINCT FROM 'published' THEN RAISE EXCEPTION 'Actor card conflict' USING ERRCODE='P4002';END IF;
 IF(SELECT count(*)FROM private.saker_actor_card_withdrawals WHERE owner_id=p_owner)>=2048 THEN RAISE EXCEPTION 'Actor card quota exceeded' USING ERRCODE='54000';END IF;
 INSERT INTO private.saker_actor_card_withdrawals(owner_id,request_id,expected_revision,expected_operation,revision)VALUES(p_owner,p_request,p_expected_revision,p_expected_operation,p_expected_revision+1);
 UPDATE private.saker_actor_card_heads SET revision=p_expected_revision+1,state='withdrawn',operation_id=NULL,updated_at=now()WHERE owner_id=p_owner;
 RETURN private.saker_actor_card_withdrawal_receipt(p_owner,p_request);
END $$;
CREATE FUNCTION public.saker_actor_card_read(p_owner uuid,p_session uuid,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_actor IS NULL THEN RAISE EXCEPTION 'Invalid actor card read' USING ERRCODE='22023';END IF;
 SELECT jsonb_build_object('actor_card_version',1,'actor_id',a.actor_id,'revision',h.revision,'published_at',to_char(o.published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'handle',o.review_json::jsonb->'handle','display_name',o.review_json::jsonb->'display_name','biography',o.review_json::jsonb->'biography','avatar',
 (SELECT jsonb_build_object('asset_id',m.asset_id,'mime_type','image/png','width',m.width,'height',m.height,'byte_length',m.byte_length,'sha256',m.sha256)FROM private.saker_actor_card_assets m WHERE m.owner_id=o.owner_id AND m.operation_id=o.operation_id AND m.image_bytes IS NOT NULL))INTO result
 FROM private.saker_actor_card_heads h JOIN private.saker_publication_actors a USING(owner_id)JOIN private.saker_actor_card_operations o ON o.owner_id=h.owner_id AND o.operation_id=h.operation_id
 WHERE a.actor_id=p_actor AND h.state='published' AND o.state='published' AND o.revision=h.revision AND private.saker_publication_visible(p_owner,h.owner_id,'public');
 IF result IS NULL THEN RAISE EXCEPTION 'Actor card unavailable' USING ERRCODE='P0002';END IF;
 RETURN result;
END $$;
CREATE FUNCTION public.saker_actor_card_asset_read(p_owner uuid,p_session uuid,p_actor uuid,p_revision integer,p_asset uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 PERFORM private.saker_publication_authorize(p_owner,p_session);
 IF p_actor IS NULL OR p_asset IS NULL OR p_revision IS NULL OR p_revision NOT BETWEEN 1 AND 1000000 THEN RAISE EXCEPTION 'Invalid actor avatar read' USING ERRCODE='22023';END IF;
 SELECT jsonb_build_object('actor_card_version',1,'actor_id',a.actor_id,'revision',h.revision,'asset_id',m.asset_id,'mime_type','image/png','width',m.width,'height',m.height,'byte_length',m.byte_length,'sha256',m.sha256,'image_base64',replace(encode(m.image_bytes,'base64'),chr(10),''))INTO result
 FROM private.saker_actor_card_heads h JOIN private.saker_publication_actors a USING(owner_id)JOIN private.saker_actor_card_operations o ON o.owner_id=h.owner_id AND o.operation_id=h.operation_id JOIN private.saker_actor_card_assets m ON m.owner_id=o.owner_id AND m.operation_id=o.operation_id
 WHERE a.actor_id=p_actor AND h.revision=p_revision AND m.asset_id=p_asset AND h.state='published' AND o.state='published' AND o.revision=h.revision AND m.image_bytes IS NOT NULL AND private.saker_publication_visible(p_owner,h.owner_id,'public');
 IF result IS NULL THEN RAISE EXCEPTION 'Actor card unavailable' USING ERRCODE='P0002';END IF;
 RETURN result;
END $$;
CREATE FUNCTION private.saker_actor_card_purge(p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 DELETE FROM private.saker_actor_card_heads WHERE owner_id=p_user;
 DELETE FROM private.saker_actor_card_operations WHERE owner_id=p_user;
 DELETE FROM private.saker_actor_card_handles WHERE owner_id=p_user;
 DELETE FROM private.saker_actor_card_withdrawals WHERE owner_id=p_user;
END $$;
CREATE OR REPLACE FUNCTION public.delete_account_owned_data(p_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM 1 FROM auth.users AS account WHERE account.id=p_user_id FOR UPDATE;
 PERFORM private.saker_publication_purge_reports(p_user_id);
 PERFORM private.saker_actor_card_purge(p_user_id);
 RETURN private.saker_sync_delete_account_owned_data_core(p_user_id);
END $$;
ALTER FUNCTION public.delete_account_owned_data(uuid)OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_account_owned_data(uuid)FROM PUBLIC,anon,authenticated,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.delete_account_owned_data(uuid)TO service_role;
REVOKE ALL ON FUNCTION private.saker_actor_card_receipt(uuid,uuid),private.saker_actor_card_head(uuid),private.saker_actor_card_withdrawal_receipt(uuid,uuid),private.saker_actor_card_purge(uuid)FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
REVOKE ALL ON FUNCTION public.saker_actor_card_current(uuid,uuid),public.saker_actor_card_prepare(uuid,uuid,uuid,integer,text),public.saker_actor_card_status(uuid,uuid,uuid),public.saker_actor_card_put_image(uuid,uuid,uuid,text),public.saker_actor_card_commit(uuid,uuid,uuid,integer,text),public.saker_actor_card_withdraw(uuid,uuid,uuid,integer,uuid),public.saker_actor_card_read(uuid,uuid,uuid),public.saker_actor_card_asset_read(uuid,uuid,uuid,integer,uuid)FROM PUBLIC,anon,authenticated,service_role,saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_actor_card_current(uuid,uuid),public.saker_actor_card_prepare(uuid,uuid,uuid,integer,text),public.saker_actor_card_status(uuid,uuid,uuid),public.saker_actor_card_put_image(uuid,uuid,uuid,text),public.saker_actor_card_commit(uuid,uuid,uuid,integer,text),public.saker_actor_card_withdraw(uuid,uuid,uuid,integer,uuid),public.saker_actor_card_read(uuid,uuid,uuid),public.saker_actor_card_asset_read(uuid,uuid,uuid,integer,uuid)TO saker_publication_executor;
NOTIFY pgrst,'reload schema';
COMMIT;
