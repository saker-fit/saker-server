-- NUT-03b catalog load (owner only; docs/release/FOOD_CATALOG_RUNBOOK.md).
-- Run from the import_fdc.mjs --out directory so the relative \copy paths resolve:
--   cd <out> && psql "<owner connection>" -X -v ON_ERROR_STOP=1 -f <repo>/scripts/catalog/load_catalog.sql
-- One transaction: readers see the previous catalog until COMMIT, and a failure leaves it
-- unchanged. food_catalog.default_portion_id is DEFERRABLE INITIALLY DEFERRED, so foods load
-- before their portions and the reference is checked at COMMIT. The branded cache is left alone.
-- Reads only importer output (USDA FDC, CC0); never food_cache.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '10min';
SET LOCAL lock_timeout = '10s';

TRUNCATE public.food_catalog_portions, public.food_catalog;
TRUNCATE public.nutrient_codes;

\copy public.nutrient_codes (key, label, unit, storage_unit, fdc_nutrient_ids, rda) FROM 'nutrient_codes.csv' WITH (FORMAT csv, HEADER true)
\copy public.food_catalog (catalog_id, fdc_id, data_type, name, category, aliases, search_text, nutrients, default_portion_id, density_g_per_ml, source_version, license) FROM 'food_catalog.csv' WITH (FORMAT csv, HEADER true)
\copy public.food_catalog_portions (portion_id, catalog_id, seq, amount, unit, modifier, description, gram_weight) FROM 'food_catalog_portions.csv' WITH (FORMAT csv, HEADER true)

SELECT data_type, count(*) AS foods FROM public.food_catalog GROUP BY data_type ORDER BY data_type;
SELECT count(*) AS portions FROM public.food_catalog_portions;
SELECT count(*) AS nutrient_codes FROM public.nutrient_codes;
COMMIT;

ANALYZE public.food_catalog;
ANALYZE public.food_catalog_portions;
ANALYZE public.nutrient_codes;

-- Size check against the ADR-0005 revisit line (400 MB of the 500 MB Free plan).
SELECT relname, pg_size_pretty(pg_total_relation_size(oid)) AS total, pg_total_relation_size(oid) AS bytes
  FROM pg_class
 WHERE oid IN ('public.food_catalog'::regclass, 'public.food_catalog_portions'::regclass,
               'public.nutrient_codes'::regclass, 'public.food_catalog_branded_cache'::regclass)
 ORDER BY relname;
SELECT pg_size_pretty(pg_database_size(current_database())) AS database_total,
       pg_database_size(current_database()) < 400 * 1024 * 1024 AS below_400_mb_revisit;
