-- Saker Friends Social Foundation production verification.
-- Replace the UUID and handle placeholders before running the execute smoke tests.

select
  proc.proname,
  pg_get_function_identity_arguments(proc.oid) as arguments
from pg_proc proc
join pg_namespace namespace on namespace.oid = proc.pronamespace
where namespace.nspname = 'public'
  and proc.proname in (
    'search_friend_candidates',
    'send_friend_request',
    'accept_friend_request',
    'decline_friend_request',
    'cancel_friend_request',
    'remove_friend',
    'block_user',
    'unblock_user',
    'list_incoming_friend_requests',
    'list_outgoing_friend_requests',
    'list_friends',
    'list_blocked_users'
  )
order by proc.proname;

select
  has_function_privilege('authenticated', 'public.search_friend_candidates(text)', 'execute') as authenticated_can_search,
  has_function_privilege('anon', 'public.search_friend_candidates(text)', 'execute') as anon_can_search;

select
  routine_schema,
  routine_name,
  grantee,
  privilege_type
from information_schema.routine_privileges
where routine_schema = 'public'
  and routine_name in (
    'search_friend_candidates',
    'send_friend_request',
    'accept_friend_request',
    'decline_friend_request',
    'cancel_friend_request',
    'remove_friend',
    'block_user',
    'unblock_user'
  )
  and grantee in ('anon', 'authenticated', 'PUBLIC')
order by routine_name, grantee, privilege_type;

select
  relname,
  relrowsecurity as rls_enabled,
  relforcerowsecurity as rls_forced
from pg_class
where oid in ('public.user_follows'::regclass, 'public.user_blocks'::regclass)
order by relname;

select
  schemaname,
  tablename,
  policyname,
  roles,
  cmd,
  qual,
  with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('user_follows', 'user_blocks')
order by tablename, policyname;

select
  table_schema,
  table_name,
  grantee,
  privilege_type
from information_schema.role_table_grants
where table_schema = 'public'
  and table_name in ('user_follows', 'user_blocks', 'user_profiles')
  and grantee in ('anon', 'authenticated', 'public')
order by table_name, grantee, privilege_type;

begin;
  set local role authenticated;
  select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true);
  select set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-000000000000","is_anonymous":false}',
    true
  );

  -- Expected: zero or one safe candidate row for an opted-in exact handle.
  select * from public.search_friend_candidates('@replace_with_opted_in_handle');
rollback;

begin;
  set local role authenticated;
  select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true);
  select set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-000000000000","is_anonymous":true}',
    true
  );

  -- Expected: SQLSTATE 28000, "saker account required".
  select * from public.search_friend_candidates('@replace_with_opted_in_handle');
rollback;
