-- Read-only post-migration checks for Performance Engine Release 1.

with expected(table_schema, table_name) as (
  values
    ('public', 'activity_performance_exclusions'),
    ('public', 'activity_performance_efforts'),
    ('public', 'athlete_daily_metrics'),
    ('public', 'athlete_attribute_snapshots'),
    ('public', 'athlete_records'),
    ('public', 'athlete_trial_previews'),
    ('private', 'performance_arena_results_source'),
    ('private', 'performance_saker_sessions_source'),
    ('private', 'performance_scoring_versions'),
    ('private', 'performance_recompute_queue')
)
select
  'performance_tables' as check_name,
  expected.table_schema,
  expected.table_name,
  tables.table_name is not null as exists
from expected
left join information_schema.tables tables
  on tables.table_schema = expected.table_schema
  and tables.table_name = expected.table_name
order by expected.table_schema, expected.table_name;

select
  'performance_rls' as check_name,
  cls.relname as table_name,
  cls.relrowsecurity as rls_enabled
from pg_class cls
join pg_namespace namespace on namespace.oid = cls.relnamespace
where namespace.nspname = 'public'
  and cls.relname in (
    'activity_performance_exclusions',
    'activity_performance_efforts',
    'athlete_daily_metrics',
    'athlete_attribute_snapshots',
    'athlete_records',
    'athlete_trial_previews'
  )
order by cls.relname;

select
  'performance_grants' as check_name,
  has_table_privilege('authenticated', 'public.activity_performance_exclusions', 'select,insert,update')
    as owner_can_manage_exclusions,
  not has_table_privilege('authenticated', 'public.activity_performance_exclusions', 'delete')
    as owner_cannot_delete_exclusion_history,
  has_table_privilege('authenticated', 'public.athlete_attribute_snapshots', 'select')
    as owner_can_read_attributes,
  not has_table_privilege('authenticated', 'public.athlete_attribute_snapshots', 'insert,update,delete')
    as client_derived_writes_denied,
  not has_table_privilege('anon', 'public.athlete_attribute_snapshots', 'select')
    as anonymous_reads_denied,
  has_function_privilege(
    'authenticated',
    'public.get_my_performance_snapshot(text)',
    'execute'
  ) as authenticated_snapshot_rpc,
  not has_function_privilege(
    'anon',
    'public.get_my_performance_snapshot(text)',
    'execute'
  ) as anonymous_snapshot_rpc_denied,
  not has_function_privilege(
    'authenticated',
    'private.refresh_performance_user(uuid)',
    'execute'
  ) as client_refresh_execution_denied,
  has_schema_privilege('service_role', 'private', 'usage')
    as service_can_use_private_schema,
  has_function_privilege(
    'service_role',
    'private.process_performance_recompute_queue(integer)',
    'execute'
  ) as service_can_process_queue;

select
  'performance_owner_policies' as check_name,
  tablename,
  policyname,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename in (
    'activity_performance_exclusions',
    'activity_performance_efforts',
    'athlete_daily_metrics',
    'athlete_attribute_snapshots',
    'athlete_records',
    'athlete_trial_previews'
  )
order by tablename, policyname;

select
  'performance_scoring_fixture' as check_name,
  version_key,
  algorithm_version,
  config_hash,
  benchmark_config ->> 'status' as approval_status,
  approved_at,
  is_active,
  not is_active and approved_at is null as safely_disabled_before_approval
from private.performance_scoring_versions
where version_key = 'saker-attributes-v1-provisional';

select
  'performance_queue' as check_name,
  count(*) as queued_users,
  max(now() - requested_at) as oldest_queue_age,
  count(*) filter (where last_error is not null) as jobs_with_errors,
  max(attempts) as maximum_attempts
from private.performance_recompute_queue;

select
  'performance_cron' as check_name,
  jobname,
  schedule,
  active,
  command
from cron.job
where jobname in (
  'saker-performance-recompute',
  'saker-performance-nightly-reconciliation'
)
order by jobname;

select
  'performance_privacy_defaults' as check_name,
  column_name,
  column_default,
  is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name = 'user_privacy_settings'
  and column_name in (
    'athlete_stats_visibility',
    'share_attribute_ratings',
    'share_run_performances',
    'share_lift_numbers',
    'share_bodyweight',
    'share_heart_rate',
    'share_training_history'
  )
order by column_name;

select
  'performance_source_safeguards' as check_name,
  count(*) filter (
    where deleted_at is not null or hidden_at is not null or is_test_activity
  ) as arena_rows_that_must_be_absent_from_canonical,
  (
    select count(*)
    from private.performance_activity_canonical canonical
    join public.arena_session_summaries summary
      on canonical.source_type = 'arena_summary'
      and canonical.source_id = summary.id::text
    where summary.deleted_at is not null
      or summary.hidden_at is not null
      or summary.is_test_activity
  ) = 0 as arena_exclusion_filter_passes
from public.arena_session_summaries;
