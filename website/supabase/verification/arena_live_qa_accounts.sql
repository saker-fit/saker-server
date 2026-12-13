-- Arena live QA account and planned workout verification.
-- Run after scripts/seed-arena-live-qa.mjs against the target project.

with expected_accounts(label, handle, expected_unit_system) as (
  values
    ('A', 'qa_arena_a', 'imperial'),
    ('B', 'qa_arena_b', 'metric')
),
account_rows as (
  select
    expected_accounts.label,
    expected_accounts.handle,
    expected_accounts.expected_unit_system,
    auth_users.id as user_id,
    case
      when auth_users.email is null then null
      else regexp_replace(auth_users.email, '(^.).*(@.*$)', '\1***\2')
    end as redacted_email,
    auth_users.email_confirmed_at is not null as email_confirmed,
    profiles.display_name,
    profiles.unit_system,
    (to_jsonb(privacy)->>'allow_friend_search_by_handle')::boolean as allow_friend_search_by_handle,
    (to_jsonb(privacy)->>'allow_friends_arena_invites')::boolean as allow_friends_arena_invites,
    privacy.arena_presence_visible
  from expected_accounts
  left join public.user_profiles profiles
    on lower(profiles.username) = expected_accounts.handle
  left join auth.users auth_users
    on auth_users.id = profiles.id
  left join public.user_privacy_settings privacy
    on privacy.user_id = profiles.id
)
select
  'qa_account_profiles' as check_name,
  label,
  handle,
  redacted_email,
  user_id is not null as profile_exists,
  email_confirmed,
  display_name is not null and btrim(display_name) <> '' as has_display_name,
  unit_system = expected_unit_system as unit_system_matches,
  allow_friend_search_by_handle is true as exact_handle_search_enabled,
  allow_friends_arena_invites is true as arena_invites_enabled,
  arena_presence_visible is true as arena_presence_enabled
from account_rows
order by label;

select
  'schema_prerequisite' as check_name,
  expected.table_name,
  expected.column_name,
  columns.column_name is not null as exists
from (
  values
    ('user_privacy_settings', 'allow_friend_search_by_handle'),
    ('user_privacy_settings', 'allow_friends_arena_invites'),
    ('user_privacy_settings', 'arena_presence_visible'),
    ('planned_workout_steps', 'distance_unit'),
    ('planned_workouts', 'session_snapshot'),
    ('planned_workouts', 'is_current')
) as expected(table_name, column_name)
left join information_schema.columns columns
  on columns.table_schema = 'public'
  and columns.table_name = expected.table_name
  and columns.column_name = expected.column_name
order by expected.table_name, expected.column_name;

select
  'friend_rpc_exists' as check_name,
  proc.proname,
  pg_get_function_identity_arguments(proc.oid) as arguments
from pg_proc proc
join pg_namespace namespace
  on namespace.oid = proc.pronamespace
where namespace.nspname = 'public'
  and proc.proname in (
    'search_friend_candidates',
    'send_friend_request',
    'accept_friend_request',
    'decline_friend_request',
    'cancel_friend_request',
    'remove_friend',
    'list_incoming_friend_requests',
    'list_outgoing_friend_requests',
    'list_friends',
    'saker_are_friends'
  )
order by proc.proname;

select
  'friend_rpc_grants' as check_name,
  case
    when to_regprocedure('public.search_friend_candidates(text)') is null then false
    else has_function_privilege('authenticated', to_regprocedure('public.search_friend_candidates(text)'), 'execute')
  end as authenticated_can_search,
  case
    when to_regprocedure('public.search_friend_candidates(text)') is null then false
    else not has_function_privilege('anon', to_regprocedure('public.search_friend_candidates(text)'), 'execute')
  end as anon_search_revoked,
  case
    when to_regprocedure('public.search_friend_candidates(text)') is null then false
    else not has_function_privilege('public', to_regprocedure('public.search_friend_candidates(text)'), 'execute')
  end as public_search_revoked,
  case
    when to_regprocedure('public.send_friend_request(uuid)') is null then false
    else has_function_privilege('authenticated', to_regprocedure('public.send_friend_request(uuid)'), 'execute')
  end as authenticated_can_send,
  case
    when to_regprocedure('public.accept_friend_request(uuid)') is null then false
    else has_function_privilege('authenticated', to_regprocedure('public.accept_friend_request(uuid)'), 'execute')
  end as authenticated_can_accept;

with qa_users as (
  select username, id
  from public.user_profiles
  where username in ('qa_arena_a', 'qa_arena_b')
)
select
  'friend_state_reset' as check_name,
  (
    select count(*)
    from public.user_follows follows
    where (
        follows.follower_id = (select id from qa_users where username = 'qa_arena_a')
        and follows.following_id = (select id from qa_users where username = 'qa_arena_b')
      )
      or (
        follows.follower_id = (select id from qa_users where username = 'qa_arena_b')
        and follows.following_id = (select id from qa_users where username = 'qa_arena_a')
      )
  ) as follow_rows_between_a_b,
  (
    select count(*)
    from public.user_blocks blocks
    where (
        blocks.blocker_id = (select id from qa_users where username = 'qa_arena_a')
        and blocks.blocked_id = (select id from qa_users where username = 'qa_arena_b')
      )
      or (
        blocks.blocker_id = (select id from qa_users where username = 'qa_arena_b')
        and blocks.blocked_id = (select id from qa_users where username = 'qa_arena_a')
      )
  ) as block_rows_between_a_b;

create temp table if not exists arena_live_qa_friend_search_smoke (
  check_name text,
  status text,
  user_id uuid,
  handle text,
  relationship_state text,
  request_id uuid
) on commit drop;

truncate table arena_live_qa_friend_search_smoke;

do $$
declare
  qa_arena_a_id uuid;
begin
  select id into qa_arena_a_id
  from public.user_profiles
  where username = 'qa_arena_a';

  if to_regprocedure('public.search_friend_candidates(text)') is null then
    insert into arena_live_qa_friend_search_smoke (check_name, status)
    values ('friend_search_smoke_a_finds_b', 'missing_search_friend_candidates_rpc');
    return;
  end if;

  if qa_arena_a_id is null then
    insert into arena_live_qa_friend_search_smoke (check_name, status)
    values ('friend_search_smoke_a_finds_b', 'missing_qa_arena_a_profile');
    return;
  end if;

  perform set_config('request.jwt.claim.sub', qa_arena_a_id::text, true);
  perform set_config(
    'request.jwt.claims',
    jsonb_build_object(
      'sub', qa_arena_a_id::text,
      'role', 'authenticated',
      'is_anonymous', false
    )::text,
    true
  );

  execute $dynamic$
    insert into arena_live_qa_friend_search_smoke (
      check_name,
      status,
      user_id,
      handle,
      relationship_state,
      request_id
    )
    select
      'friend_search_smoke_a_finds_b',
      'executed',
      user_id,
      handle,
      relationship_state,
      request_id
    from public.search_friend_candidates('@qa_arena_b')
  $dynamic$;

  if not exists (select 1 from arena_live_qa_friend_search_smoke) then
    insert into arena_live_qa_friend_search_smoke (check_name, status)
    values ('friend_search_smoke_a_finds_b', 'executed_no_rows');
  end if;
end $$;

select * from arena_live_qa_friend_search_smoke;

with owner_account as (
  select id
  from public.user_profiles
  where username = 'qa_arena_a'
),
fixture as (
  select planned.*
  from public.planned_workouts planned
  where planned.user_id = (select id from owner_account)
    and planned.name = 'QA Arena Endurance 20'
    and planned.is_current is true
  order by planned.created_at desc, planned.id desc
  limit 1
),
step_summary as (
  select
    planned_workout_id,
    count(*) as step_count,
    count(*) filter (
      where step_type::text = 'warmup'
        and duration_type::text = 'time'
        and duration_value = 300
    ) as warmup_5_min_count,
    count(*) filter (
      where step_type::text = 'active'
        and duration_type::text = 'time'
        and duration_value = 600
    ) as steady_10_min_count,
    count(*) filter (
      where step_type::text = 'cooldown'
        and duration_type::text = 'time'
        and duration_value = 300
    ) as cooldown_5_min_count
  from public.planned_workout_steps
  where planned_workout_id = (select id from fixture)
  group by planned_workout_id
)
select
  'planned_workout_fixture' as check_name,
  fixture.id as planned_workout_id,
  fixture.user_id = (select id from owner_account) as owned_by_qa_arena_a,
  fixture.workout_type in ('run', 'bike') as arena_endurance_type,
  fixture.duration_minutes = 20 as target_duration_20_min,
  fixture.target_distance_m is null or fixture.target_distance_m = 5000 as target_distance_supported,
  coalesce(step_summary.step_count, 0) >= 3 as has_at_least_three_segments,
  coalesce(step_summary.warmup_5_min_count, 0) = 1 as has_warmup_5_min,
  coalesce(step_summary.steady_10_min_count, 0) = 1 as has_steady_10_min,
  coalesce(step_summary.cooldown_5_min_count, 0) = 1 as has_cooldown_5_min,
  '/arena?workoutId=' || fixture.id as arena_workout_url
from fixture
left join step_summary
  on step_summary.planned_workout_id = fixture.id;

with relevant_tables(table_name) as (
  values
    ('public.user_profiles'),
    ('public.user_settings'),
    ('public.user_privacy_settings'),
    ('public.user_follows'),
    ('public.user_blocks'),
    ('public.planned_workouts'),
    ('public.planned_workout_steps')
)
select
  'rls_enabled' as check_name,
  relevant_tables.table_name,
  cls.relrowsecurity as rls_enabled
from relevant_tables
left join pg_class cls
  on cls.oid = to_regclass(relevant_tables.table_name)
order by relevant_tables.table_name;
