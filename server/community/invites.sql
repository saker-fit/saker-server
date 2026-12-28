-- Invite codes for a self-hosted server whose sign-ups are invite-only
-- (SAKER_INVITE_ONLY="true" in .env). Safe to run on every start.
--
-- ./users.sh invite makes a code; the sign-in service asks
-- saker_community.before_user_created (its before-user-created hook) before
-- every sign-up, and the hook lets the sign-up through only with a code that
-- is unexpired and has uses left, sent by the app as user metadata
-- invite_code. Accounts the operator adds with ./users.sh add do not pass
-- through the hook.
create table if not exists saker_community.invites (
  code text primary key check (code ~ '^[A-HJ-NP-Z2-9]{8}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  max_uses integer not null check (max_uses between 1 and 1000),
  uses integer not null default 0 check (uses >= 0),
  note text check (note is null or char_length(note) <= 80)
);
revoke all on saker_community.invites from public;

create or replace function saker_community.before_user_created(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text := upper(btrim(coalesce(event #>> '{user,user_metadata,invite_code}', '')));
begin
  if v_code ~ '^[A-HJ-NP-Z2-9]{8}$' then
    update saker_community.invites
       set uses = uses + 1
     where code = v_code and uses < max_uses and expires_at > now();
    if found then
      return '{}'::jsonb;
    end if;
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403,
    'message', 'This server needs an invite code to sign up. Ask the person who runs it for one.'));
end
$$;
revoke all on function saker_community.before_user_created(jsonb) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function saker_community.before_user_created(jsonb) from anon, authenticated, service_role;
  end if;
end
$$;
grant usage on schema saker_community to supabase_auth_admin;
grant execute on function saker_community.before_user_created(jsonb) to supabase_auth_admin;
