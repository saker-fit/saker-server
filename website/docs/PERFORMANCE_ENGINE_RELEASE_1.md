# Performance Engine Release 1

Release 1 is web-first and enabled by default after the production database
rollout. Set the server-only environment variable
`SAKER_PERFORMANCE_ENABLED=false` only for an emergency rollback.

## Rollout

1. Apply `20260728021106_performance_engine_release_1.sql` to a Supabase
   development branch.
2. Run the database security and performance advisors.
3. Run `supabase/verification/performance_engine_release_1.sql`.
4. Review and approve the
   `saker-attributes-v1-provisional` benchmark fixture with product and sports
   science. Approval must set `approved_at` before setting `is_active = true`;
   approved benchmark/configuration fields become immutable. Only `is_active`
   may change afterward so operators can rotate versions safely.
5. Run `private.enqueue_all_performance_users()` as an operator and allow the
   queue to backfill.
6. Confirm queue age, attempts, and errors are healthy. The web route and
   navigation are enabled by default; use `SAKER_PERFORMANCE_ENABLED=false`
   only if a rollback is required.

Do not expose the flag as a `NEXT_PUBLIC_` value. Navigation and route access
are decided on the server.

## Operations

The recomputation worker runs every two minutes and uses queue upserts,
`FOR UPDATE SKIP LOCKED`, and per-user advisory transaction locks. Nightly
reconciliation re-enqueues every athlete with a qualifying source row.

Use the verification query to monitor:

- oldest queued job age;
- jobs with errors and maximum retry count;
- cron job status;
- active scoring version and approval state;
- RLS and grants on every derived table.

The page target is a normal read under 1.5 seconds. Derived rows should be no
more than five minutes stale after external edits. Keep the feature disabled if
either threshold is persistently missed.

## Trust boundaries

- Browser clients may read only their own derived rows.
- Browser clients may insert/update only their own Performance exclusions and
  privacy settings.
- Derived writes, scoring-version changes, queue processing, and recomputation
  are service-owned.
- The snapshot RPC is owner-scoped and authenticated.
- Competitive percentiles, friend matchups, and social scoring do not exist in
  Release 1.
- Athlete Card PNGs are returned with `private, no-store` and are never written
  to public storage.
