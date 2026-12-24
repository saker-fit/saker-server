-- Forward only: tells foods a person submitted for review from foods their phone cached after a scan,
-- so /ops can list the submitted ones. Needs 20261226100000.
--
-- contribute_food_to_cache ("Submit to Saker for Review") marks its rows with is_manual_contribution,
-- also when the same person's own scan stored the barcode before. Waiting for review means:
-- is_manual_contribution AND NOT is_shared AND NOT is_verified. Clients still cannot remove the mark.
BEGIN;
SET LOCAL lock_timeout = '10s';

COMMENT ON COLUMN public.food_cache.is_manual_contribution IS
  'A person typed this food in and submitted it for review; others see it once is_verified.';

DO $patch$
DECLARE
  p record;
  v_def text;
BEGIN
  FOR p IN
    SELECT * FROM (VALUES
      ('private.saker_food_cache_write_guard()',
       'NEW.is_manual_contribution IS DISTINCT FROM OLD.is_manual_contribution',
       '(OLD.is_manual_contribution AND NOT NEW.is_manual_contribution)'),
      ('public.contribute_food_to_cache(text,text,text,double precision,double precision,double precision,double precision,double precision,text)',
       'created_by, created_at, last_synced' || chr(10) || '  ) VALUES (',
       'created_by, created_at, last_synced, is_manual_contribution' || chr(10) || '  ) VALUES ('),
      ('public.contribute_food_to_cache(text,text,text,double precision,double precision,double precision,double precision,double precision,text)',
       '_caller, now(), now()' || chr(10),
       '_caller, now(), now(), true' || chr(10)),
      ('public.contribute_food_to_cache(text,text,text,double precision,double precision,double precision,double precision,double precision,text)',
       'last_synced       = now()' || chr(10) || '  WHERE food_cache.last_synced < now() - interval ''1 day''',
       'last_synced       = now(),' || chr(10) || '    is_manual_contribution = true' || chr(10)
         || '  WHERE (food_cache.last_synced < now() - interval ''1 day'' OR NOT food_cache.is_manual_contribution)')
    ) AS v(fn, old_text, new_text)
  LOOP
    v_def := replace(pg_get_functiondef(p.fn::regprocedure), chr(13), '');
    IF (length(v_def) - length(replace(v_def, p.old_text, ''))) / length(p.old_text) <> 1 THEN
      RAISE EXCEPTION '% does not have the expected shape; patch it by hand', p.fn;
    END IF;
    EXECUTE replace(v_def, p.old_text, p.new_text);
  END LOOP;
END
$patch$;

COMMIT;
