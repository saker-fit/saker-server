-- Local self-host forward compatibility: one timestamp can contain distinct
-- native records. Owner/sync UUID, protocol receipts and client native keys
-- determine identity; a timestamp alone cannot determine record equivalence.
-- No row, grant, RLS policy, function ACL, revision or trigger is changed.
BEGIN;

LOCK TABLE public.weight_logs IN SHARE MODE;

DO $expected_index$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_am AS am ON am.oid = c.relam
    WHERE n.nspname = 'public' AND c.relname = 'idx_weight_logs_hc_dedup'
      AND i.indrelid = 'public.weight_logs'::regclass
      AND i.indisvalid AND i.indisready AND NOT i.indisprimary
      AND i.indnatts = 2 AND am.amname = 'btree'
      AND pg_catalog.pg_get_expr(i.indpred, i.indrelid) = '(log_source = ''health_connect''::text)'
      AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
        FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ordinality)
        JOIN pg_catalog.pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
      ) = ARRAY['user_id', 'logged_at']::text[]
  ) THEN
    RAISE EXCEPTION 'Native Weight compatibility requires the known health timestamp index';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index AS i
    WHERE i.indexrelid = 'public.weight_logs_user_sync_id_key'::regclass
      AND i.indrelid = 'public.weight_logs'::regclass AND i.indisunique
      AND i.indisvalid AND i.indisready AND i.indnatts = 2 AND i.indpred IS NULL
      AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
        FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ordinality)
        JOIN pg_catalog.pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
      ) = ARRAY['user_id', 'sync_id']::text[]
  ) THEN
    RAISE EXCEPTION 'Native Weight compatibility requires owner/sync UUID uniqueness';
  END IF;
END;
$expected_index$;

DROP INDEX public.idx_weight_logs_hc_dedup;
CREATE INDEX idx_weight_logs_hc_dedup ON public.weight_logs (user_id, logged_at)
  WHERE log_source = 'health_connect';
COMMENT ON INDEX public.idx_weight_logs_hc_dedup IS
  'Health timestamp lookup, not identity: distinct native records may share an instant. Owner/sync UUID uniqueness and immutable operation receipts remain authoritative.';

NOTIFY pgrst, 'reload schema';
COMMIT;
