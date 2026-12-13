-- Local synthetic self-host forward extension only. No managed application.
-- Separate server-only publication namespace; no private workout lookup, public
-- actor card, federation enablement, delivery, or anonymous asset read.
BEGIN;
CREATE ROLE saker_publication_executor NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT saker_publication_executor TO authenticator;
GRANT USAGE ON SCHEMA public TO saker_publication_executor;

CREATE TABLE private.saker_publication_actors (
  owner_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  federation_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.saker_publication_operations (
  owner_id uuid NOT NULL REFERENCES private.saker_publication_actors(owner_id) ON DELETE CASCADE,
  operation_id uuid NOT NULL,
  post_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  review_json text NOT NULL CHECK (octet_length(review_json) BETWEEN 1 AND 262144),
  review_sha256 text NOT NULL CHECK (review_sha256 ~ '^[0-9a-f]{64}$'),
  audience text NOT NULL CHECK (audience IN ('private','followers','public')),
  state text NOT NULL DEFAULT 'prepared' CHECK (state IN ('prepared','published')),
  consent_revision integer NOT NULL DEFAULT 0 CHECK (consent_revision IN (0,1)),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (owner_id, operation_id),
  CHECK ((state = 'prepared' AND consent_revision = 0 AND published_at IS NULL)
    OR (state = 'published' AND consent_revision = 1 AND published_at IS NOT NULL))
);
CREATE TABLE private.saker_publication_assets (
  asset_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  slot integer NOT NULL CHECK (slot BETWEEN 0 AND 9),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 1200),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 1200),
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 8388608),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  image_bytes bytea,
  FOREIGN KEY (owner_id,operation_id) REFERENCES private.saker_publication_operations(owner_id,operation_id) ON DELETE CASCADE,
  UNIQUE (owner_id,operation_id,slot),
  CHECK (image_bytes IS NULL OR (octet_length(image_bytes) = byte_length
    AND encode(extensions.digest(image_bytes,'sha256'),'hex') = sha256))
);
ALTER TABLE private.saker_publication_actors ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.saker_publication_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.saker_publication_assets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.saker_publication_actors, private.saker_publication_operations,
  private.saker_publication_assets FROM PUBLIC, anon, authenticated, service_role, saker_publication_executor;
COMMENT ON TABLE private.saker_publication_operations IS
  'Exact separately reviewed bytes; prepared rows have no visibility or delivery effect. Server-only consent revision is not official result verification.';
COMMENT ON TABLE private.saker_publication_assets IS
  'Immutable transformed publication bytes in an independent namespace. Never a private Storage URL or source attachment.';

CREATE FUNCTION private.saker_publication_unique_json(p_json json, p_depth integer DEFAULT 0)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE child json;
BEGIN
  IF p_depth > 32 THEN RETURN false; END IF;
  IF json_typeof(p_json) = 'object' THEN
    IF EXISTS (SELECT 1 FROM json_each(p_json) GROUP BY key HAVING count(*) > 1) THEN RETURN false; END IF;
    FOR child IN SELECT value FROM json_each(p_json) LOOP
      IF NOT private.saker_publication_unique_json(child,p_depth+1) THEN RETURN false; END IF;
    END LOOP;
  ELSIF json_typeof(p_json) = 'array' THEN
    FOR child IN SELECT value FROM json_array_elements(p_json) LOOP
      IF NOT private.saker_publication_unique_json(child,p_depth+1) THEN RETURN false; END IF;
    END LOOP;
  END IF;
  RETURN true;
END $$;

CREATE FUNCTION private.saker_publication_number(p_value jsonb, p_max numeric, p_integer boolean DEFAULT true)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE n numeric;
BEGIN
  IF jsonb_typeof(p_value) IS DISTINCT FROM 'number' THEN RETURN false; END IF;
  n := p_value::numeric;
  RETURN n >= 0 AND n <= p_max AND (NOT p_integer OR trunc(n) = n);
END $$;

CREATE FUNCTION private.saker_publication_validate(p_text text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE j jsonb; p jsonb; item jsonb; k text; d date; original json;
BEGIN
  IF p_text IS NULL OR octet_length(p_text) NOT BETWEEN 1 AND 262144 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  original := p_text::json;
  IF NOT private.saker_publication_unique_json(original) THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  j := original::jsonb;
  IF jsonb_typeof(j) IS DISTINCT FROM 'object' OR
    NOT j ?& ARRAY['publication_version','caption','audience','projection','media'] OR
    j - ARRAY['publication_version','caption','audience','projection','media'] <> '{}'::jsonb OR
    j->'publication_version' IS DISTINCT FROM '1'::jsonb OR
    j->>'audience' NOT IN ('private','followers','public') OR
    jsonb_typeof(j->'audience') IS DISTINCT FROM 'string' OR
    jsonb_typeof(j->'caption') IS DISTINCT FROM 'string' OR length(j->>'caption') > 5000 OR
    translate(j->>'caption',E'\t\n\r','') ~ '[[:cntrl:]]' OR
    jsonb_typeof(j->'media') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  p := j->'projection';
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR
    NOT p ?& ARRAY['schema_version','kind','metrics_version','evidence_class'] OR
    p - ARRAY['schema_version','kind','metrics_version','evidence_class','title','local_date','sport','working_set_count','duration_seconds','external_load_volume_kg','exercise_references'] <> '{}'::jsonb OR
    p->'schema_version' IS DISTINCT FROM '1'::jsonb OR p->>'kind' IS DISTINCT FROM 'workout_summary' OR
    p->>'metrics_version' IS DISTINCT FROM 'external-load-volume-v1' OR p->>'evidence_class' IS DISTINCT FROM 'self_claimed' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF p ? 'title' AND (jsonb_typeof(p->'title') IS DISTINCT FROM 'string' OR length(p->>'title') > 200 OR btrim(p->>'title') = '' OR p->>'title' ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF p ? 'local_date' THEN
    IF jsonb_typeof(p->'local_date') IS DISTINCT FROM 'string' OR p->>'local_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    d := (p->>'local_date')::date;
    IF to_char(d,'YYYY-MM-DD') <> p->>'local_date' OR p->>'local_date' LIKE '0000-%' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  END IF;
  IF p ? 'sport' AND (jsonb_typeof(p->'sport') IS DISTINCT FROM 'string' OR p->>'sport' !~ '^[a-z][a-z0-9_]{0,39}$') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF (p ? 'working_set_count' AND NOT private.saker_publication_number(p->'working_set_count',100000)) OR
    (p ? 'duration_seconds' AND NOT private.saker_publication_number(p->'duration_seconds',604800)) OR
    (p ? 'external_load_volume_kg' AND NOT private.saker_publication_number(p->'external_load_volume_kg',1000000000000,false)) THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  IF p ? 'exercise_references' THEN
    IF jsonb_typeof(p->'exercise_references') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    IF jsonb_array_length(p->'exercise_references') > 100 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(p->'exercise_references') LOOP
      IF jsonb_typeof(item) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      IF item->>'kind' = 'catalog' THEN
        IF NOT item ?& ARRAY['kind','namespace','key'] OR item - ARRAY['kind','namespace','key'] <> '{}'::jsonb OR
          jsonb_typeof(item->'namespace') IS DISTINCT FROM 'string' OR length(item->>'namespace') > 1024 OR
          item->>'namespace' !~ '^https://([a-z0-9][a-z0-9.-]*|\[[0-9a-f:]+\])/catalog/exercises$' OR
          jsonb_typeof(item->'key') IS DISTINCT FROM 'string' OR item->>'key' !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      ELSIF item->>'kind' = 'authored' THEN
        IF NOT item ?& ARRAY['kind','reference','label'] OR item - ARRAY['kind','reference','label'] <> '{}'::jsonb OR
          jsonb_typeof(item->'reference') IS DISTINCT FROM 'string' OR item->>'reference' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR
          jsonb_typeof(item->'label') IS DISTINCT FROM 'string' OR length(item->>'label') > 200 OR btrim(item->>'label') = '' OR item->>'label' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      ELSE RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    END LOOP;
  END IF;
  IF jsonb_array_length(j->'media') > 10 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(j->'media') LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR NOT item ?& ARRAY['mime_type','width','height','byte_length','sha256'] OR
      item - ARRAY['mime_type','width','height','byte_length','sha256'] <> '{}'::jsonb OR item->>'mime_type' IS DISTINCT FROM 'image/png' OR
      NOT private.saker_publication_number(item->'width',1200) OR (item->>'width')::numeric < 1 OR
      NOT private.saker_publication_number(item->'height',1200) OR (item->>'height')::numeric < 1 OR
      NOT private.saker_publication_number(item->'byte_length',8388608) OR (item->>'byte_length')::numeric < 1 OR
      jsonb_typeof(item->'sha256') IS DISTINCT FROM 'string' OR item->>'sha256' !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
  END LOOP;
  RETURN j;
EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023';
END $$;

CREATE FUNCTION private.saker_publication_authorize(p_owner uuid,p_session uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF current_setting('role',true) IS DISTINCT FROM 'saker_publication_executor' THEN RAISE EXCEPTION 'Publication executor required' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM auth.users WHERE id=p_owner AND NOT is_anonymous AND deleted_at IS NULL AND (banned_until IS NULL OR banned_until <= now()) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publication account unavailable' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM auth.sessions WHERE id=p_session AND user_id=p_owner AND (not_after IS NULL OR not_after > now()) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publication session unavailable' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION private.saker_publication_receipt(p_owner uuid,p_operation uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('publication_version',1,'operation_id',o.operation_id,'review_sha256',o.review_sha256,
    'actor_id',a.actor_id,'post_id',o.post_id,'visibility',o.audience,'state',o.state,
    'media',COALESCE((SELECT jsonb_agg(jsonb_build_object('asset_id',m.asset_id,'uploaded',m.image_bytes IS NOT NULL,
      'mime_type','image/png','width',m.width,'height',m.height,'byte_length',m.byte_length,'sha256',m.sha256) ORDER BY m.slot)
      FROM private.saker_publication_assets m WHERE m.owner_id=o.owner_id AND m.operation_id=o.operation_id),'[]'::jsonb))
  FROM private.saker_publication_operations o JOIN private.saker_publication_actors a USING(owner_id)
  WHERE o.owner_id=p_owner AND o.operation_id=p_operation;
$$;

CREATE FUNCTION public.saker_publication_prepare(p_owner uuid,p_session uuid,p_operation uuid,p_review text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE reviewed jsonb; prior private.saker_publication_operations; item jsonb; ordinal bigint; hash text;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  IF p_operation IS NULL OR p_operation::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN RAISE EXCEPTION 'Invalid publication operation' USING ERRCODE='22023'; END IF;
  reviewed := private.saker_publication_validate(p_review);
  hash := encode(extensions.digest(convert_to(p_review,'UTF8'),'sha256'),'hex');
  INSERT INTO private.saker_publication_actors(owner_id) VALUES(p_owner) ON CONFLICT(owner_id) DO NOTHING;
  PERFORM 1 FROM private.saker_publication_actors WHERE owner_id=p_owner FOR UPDATE;
  SELECT * INTO prior FROM private.saker_publication_operations WHERE owner_id=p_owner AND operation_id=p_operation FOR UPDATE;
  IF FOUND THEN
    IF prior.review_json <> p_review OR prior.review_sha256 <> hash THEN RAISE EXCEPTION 'Publication conflict' USING ERRCODE='23505'; END IF;
    RETURN private.saker_publication_receipt(p_owner,p_operation);
  END IF;
  IF (SELECT count(*) FROM private.saker_publication_operations WHERE owner_id=p_owner) >= 2048 OR
    (SELECT count(*) FROM private.saker_publication_operations WHERE owner_id=p_owner AND state='prepared') >= 32 OR
    COALESCE((SELECT sum(byte_length) FROM private.saker_publication_assets WHERE owner_id=p_owner),0)
      + COALESCE((SELECT sum((value->>'byte_length')::bigint) FROM jsonb_array_elements(reviewed->'media')),0) > 536870912 THEN
    RAISE EXCEPTION 'Publication quota exceeded' USING ERRCODE='54000'; END IF;
  INSERT INTO private.saker_publication_operations(owner_id,operation_id,review_json,review_sha256,audience)
    VALUES(p_owner,p_operation,p_review,hash,reviewed->>'audience');
  FOR item,ordinal IN SELECT value, ordinality FROM jsonb_array_elements(reviewed->'media') WITH ORDINALITY LOOP
    INSERT INTO private.saker_publication_assets(owner_id,operation_id,slot,width,height,byte_length,sha256)
      VALUES(p_owner,p_operation,ordinal-1,(item->>'width')::numeric::integer,(item->>'height')::numeric::integer,(item->>'byte_length')::numeric::integer,item->>'sha256');
  END LOOP;
  RETURN private.saker_publication_receipt(p_owner,p_operation);
END $$;

CREATE FUNCTION public.saker_publication_status(p_owner uuid,p_session uuid,p_operation uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  result := private.saker_publication_receipt(p_owner,p_operation);
  IF result IS NULL THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  RETURN result;
END $$;

CREATE FUNCTION public.saker_publication_put_image(p_owner uuid,p_session uuid,p_operation uuid,p_index integer,p_image_hex text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE asset private.saker_publication_assets; bytes bytea;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  PERFORM 1 FROM private.saker_publication_operations WHERE owner_id=p_owner AND operation_id=p_operation FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO asset FROM private.saker_publication_assets WHERE owner_id=p_owner AND operation_id=p_operation AND slot=p_index;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid publication asset' USING ERRCODE='22023'; END IF;
  IF p_image_hex IS NULL OR length(p_image_hex) <> asset.byte_length*2 OR p_image_hex !~ '^[0-9a-f]+$' THEN RAISE EXCEPTION 'Invalid publication asset' USING ERRCODE='22023'; END IF;
  bytes := decode(p_image_hex,'hex');
  IF encode(extensions.digest(bytes,'sha256'),'hex') <> asset.sha256 OR
    (asset.image_bytes IS NOT NULL AND asset.image_bytes <> bytes) THEN RAISE EXCEPTION 'Invalid publication asset' USING ERRCODE='22023'; END IF;
  UPDATE private.saker_publication_assets SET image_bytes=bytes WHERE asset_id=asset.asset_id AND image_bytes IS NULL;
  RETURN private.saker_publication_receipt(p_owner,p_operation);
END $$;

CREATE FUNCTION public.saker_publication_commit(p_owner uuid,p_session uuid,p_operation uuid,p_review text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE prior private.saker_publication_operations;
BEGIN
  PERFORM private.saker_publication_authorize(p_owner,p_session);
  SELECT * INTO prior FROM private.saker_publication_operations WHERE owner_id=p_owner AND operation_id=p_operation FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Publication unavailable' USING ERRCODE='P0002'; END IF;
  IF p_review IS DISTINCT FROM prior.review_json OR EXISTS(SELECT 1 FROM private.saker_publication_assets WHERE owner_id=p_owner AND operation_id=p_operation AND image_bytes IS NULL) THEN RAISE EXCEPTION 'Publication conflict' USING ERRCODE='23505'; END IF;
  UPDATE private.saker_publication_operations SET state='published',consent_revision=1,published_at=now()
    WHERE owner_id=p_owner AND operation_id=p_operation AND state='prepared';
  RETURN private.saker_publication_receipt(p_owner,p_operation);
END $$;

REVOKE ALL ON FUNCTION private.saker_publication_unique_json(json,integer), private.saker_publication_number(jsonb,numeric,boolean),
  private.saker_publication_validate(text), private.saker_publication_authorize(uuid,uuid), private.saker_publication_receipt(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role, saker_publication_executor;
REVOKE ALL ON FUNCTION public.saker_publication_prepare(uuid,uuid,uuid,text), public.saker_publication_status(uuid,uuid,uuid),
  public.saker_publication_put_image(uuid,uuid,uuid,integer,text), public.saker_publication_commit(uuid,uuid,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role, saker_publication_executor;
GRANT EXECUTE ON FUNCTION public.saker_publication_prepare(uuid,uuid,uuid,text), public.saker_publication_status(uuid,uuid,uuid),
  public.saker_publication_put_image(uuid,uuid,uuid,integer,text), public.saker_publication_commit(uuid,uuid,uuid,text)
  TO saker_publication_executor;
NOTIFY pgrst, 'reload schema';
COMMIT;
