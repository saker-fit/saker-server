-- Forward-only extension for the approved synthetic routine-template contract.
-- Keeps exact stored reviews, receipt version, existing RPC ACLs and ownership.
-- No table/grant/authorization mutation and no production routing activation.
BEGIN;
CREATE OR REPLACE FUNCTION private.saker_publication_validate(p_text text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE j jsonb; p jsonb; item jsonb; k text; d date; original json; exercise jsonb; prescription jsonb; definition jsonb; authored jsonb := '{}'::jsonb; set_count integer := 0;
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
  IF p->>'kind' = 'routine_template' THEN
    IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR
      NOT p ?& ARRAY['schema_version','kind','template_version','exercises'] OR
      p - ARRAY['schema_version','kind','template_version','exercises','title','instructions'] <> '{}'::jsonb OR
      p->'schema_version' IS DISTINCT FROM '1'::jsonb OR p->'template_version' IS DISTINCT FROM '1'::jsonb OR
      jsonb_typeof(p->'exercises') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    IF jsonb_array_length(p->'exercises') > 100 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    IF p ? 'title' AND (jsonb_typeof(p->'title') IS DISTINCT FROM 'string' OR length(p->>'title') > 200 OR btrim(p->>'title') = '' OR p->>'title' ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    IF p ? 'instructions' AND (jsonb_typeof(p->'instructions') IS DISTINCT FROM 'string' OR length(p->>'instructions') > 5000 OR btrim(p->>'instructions') = '' OR translate(p->>'instructions',E'\t\n\r','') ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
    FOR exercise IN SELECT value FROM jsonb_array_elements(p->'exercises') LOOP
      IF jsonb_typeof(exercise) IS DISTINCT FROM 'object' OR NOT exercise ? 'definition' OR
        exercise - ARRAY['definition','instructions','rest_seconds','warmup_rest_seconds','sets'] <> '{}'::jsonb THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      definition := exercise->'definition';
      IF jsonb_typeof(definition) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      IF definition->>'kind' = 'catalog' THEN
        IF NOT definition ?& ARRAY['kind','namespace','key'] OR definition - ARRAY['kind','namespace','key'] <> '{}'::jsonb OR
          jsonb_typeof(definition->'namespace') IS DISTINCT FROM 'string' OR length(definition->>'namespace') > 1024 OR
          definition->>'namespace' !~ '^https://([a-z0-9][a-z0-9.-]*|\[[0-9a-f:]+\])/catalog/exercises$' OR
          jsonb_typeof(definition->'key') IS DISTINCT FROM 'string' OR definition->>'key' !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      ELSIF definition->>'kind' = 'authored' THEN
        IF NOT definition ?& ARRAY['kind','reference','label'] OR definition - ARRAY['kind','reference','label'] <> '{}'::jsonb OR
          jsonb_typeof(definition->'reference') IS DISTINCT FROM 'string' OR definition->>'reference' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' OR
          jsonb_typeof(definition->'label') IS DISTINCT FROM 'string' OR length(definition->>'label') > 200 OR btrim(definition->>'label') = '' OR definition->>'label' ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      ELSE RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      IF definition->>'kind' = 'authored' THEN
        IF authored ? (definition->>'reference') AND authored->>(definition->>'reference') IS DISTINCT FROM definition->>'label' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
        authored := authored || jsonb_build_object(definition->>'reference',definition->>'label');
      END IF;
      IF exercise ? 'instructions' AND (jsonb_typeof(exercise->'instructions') IS DISTINCT FROM 'string' OR length(exercise->>'instructions') > 2000 OR btrim(exercise->>'instructions') = '' OR translate(exercise->>'instructions',E'\t\n\r','') ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      IF (exercise ? 'rest_seconds' AND NOT private.saker_publication_number(exercise->'rest_seconds',86400)) OR
         (exercise ? 'warmup_rest_seconds' AND NOT private.saker_publication_number(exercise->'warmup_rest_seconds',86400)) THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
      IF exercise ? 'sets' THEN
        IF jsonb_typeof(exercise->'sets') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
        set_count := set_count + jsonb_array_length(exercise->'sets');
        IF jsonb_array_length(exercise->'sets') > 100 OR set_count > 300 THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
        FOR prescription IN SELECT value FROM jsonb_array_elements(exercise->'sets') LOOP
          IF jsonb_typeof(prescription) IS DISTINCT FROM 'object' OR prescription = '{}'::jsonb OR
            prescription - ARRAY['target_reps','target_weight_kg','target_rpe','set_type'] <> '{}'::jsonb THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
          IF (prescription ? 'target_reps' AND NOT private.saker_publication_number(prescription->'target_reps',10000)) OR
             (prescription ? 'target_weight_kg' AND NOT private.saker_publication_number(prescription->'target_weight_kg',10000,false)) OR
             (prescription ? 'target_rpe' AND NOT private.saker_publication_number(prescription->'target_rpe',10,false)) OR
             (prescription ? 'set_type' AND (jsonb_typeof(prescription->'set_type') IS DISTINCT FROM 'string' OR prescription->>'set_type' NOT IN ('N','W','D','F'))) THEN RAISE EXCEPTION 'Invalid publication' USING ERRCODE='22023'; END IF;
        END LOOP;
      END IF;
    END LOOP;
  ELSE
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

COMMENT ON FUNCTION private.saker_publication_validate(text) IS
  'Closed workout-summary/routine-template review allowlist; exact bytes remain the consent boundary. Parsing confers no catalog or issuer trust.';
NOTIFY pgrst, 'reload schema';
COMMIT;