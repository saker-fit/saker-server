-- Saker Pro for people whose account is on a self-hosted server (owner
-- decision, December 9, 2026: no saker.fit login, the store receipt is
-- enough). Safe to run more than once. Needs 20261206100000 (BE2-04
-- billing_customers and the text billing overloads).
--
-- How it works:
--   * The app makes a random RevenueCat customer id of the form sh_<32 hex>
--     and buys Saker Pro in the App Store or Google Play under that id. The
--     id never leaves the phone except to RevenueCat and the Saker API.
--   * When RevenueCat reports the purchase (webhook, or the app asking for a
--     refresh), the Saker API reads the subscriber from RevenueCat itself and
--     only then calls billing_selfhost_account, which makes one stand-in
--     account for that id. The stand-in has no password, cannot sign in and
--     is private: it exists only so the existing entitlement rows and the
--     built-in AI ledger, which point at auth.users, work unchanged.
--   * The built-in AI then accepts the id as the caller (POST
--     /v1/ai/selfhost/messages) and checks Pro and the allowance for the
--     stand-in account exactly as for any Saker Cloud account.

create table if not exists private.selfhost_pro_customers (
  customer_id text primary key check (customer_id ~ '^sh_[0-9a-f]{32}$'),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  created_at timestamptz not null default pg_catalog.now()
);
alter table private.selfhost_pro_customers enable row level security;
revoke all on table private.selfhost_pro_customers
  from public, anon, authenticated, service_role;
comment on table private.selfhost_pro_customers is
  'Saker Pro bought from a self-hosted account: RevenueCat customer id -> stand-in account. '
  'No client access; read and written only through saker_semantic.billing_* functions.';

-- RevenueCat app_user_id -> account (replaces the BE2-04 version): the
-- legacy uuid of an existing account, an opaque rc_ id, or a self-hosted
-- sh_ id that already has its stand-in account. Never creates anything.
create or replace function saker_semantic.billing_resolve_customer(p_app_user_id text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_id text := pg_catalog.btrim(coalesce(p_app_user_id, ''));
  v_user uuid;
begin
  perform private.saker_billing_require_api_role();
  if v_id ~ '^rc_[0-9a-f]{32}$' then
    select bc.user_id into v_user
      from private.billing_customers as bc where bc.customer_id = v_id;
  elsif v_id ~ '^sh_[0-9a-f]{32}$' then
    select sc.user_id into v_user
      from private.selfhost_pro_customers as sc where sc.customer_id = v_id;
  elsif v_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select u.id into v_user from auth.users as u where u.id = v_id::uuid;
  end if;
  return v_user;
end;
$function$;

-- The stand-in account for a self-hosted Pro customer, made on first use.
-- The Saker API calls it only after RevenueCat itself named the id (a
-- webhook it verified, or a subscriber read showing an active purchase), so
-- made-up ids never create anything. At most 500 new ones a day.
create or replace function saker_semantic.billing_selfhost_account(p_customer_id text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_id text := pg_catalog.btrim(coalesce(p_customer_id, ''));
  v_user uuid;
begin
  perform private.saker_billing_require_api_role();
  if v_id !~ '^sh_[0-9a-f]{32}$' then
    return null;
  end if;
  select sc.user_id into v_user
    from private.selfhost_pro_customers as sc where sc.customer_id = v_id;
  if v_user is not null then
    return v_user;
  end if;
  if (select pg_catalog.count(*) from private.selfhost_pro_customers as sc
       where sc.created_at > pg_catalog.now() - interval '1 day') >= 500 then
    raise exception 'Too many new self-hosted Pro customers today.'
      using errcode = '54000';
  end if;
  -- Serialises two first uses of one id.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('selfhost_pro:' || v_id));
  select sc.user_id into v_user
    from private.selfhost_pro_customers as sc where sc.customer_id = v_id;
  if v_user is not null then
    return v_user;
  end if;
  v_user := pg_catalog.gen_random_uuid();
  -- No password, not an email sign-in, banned from signing in at all.
  insert into auth.users (
    id, instance_id, aud, role, email, is_sso_user, banned_until,
    email_confirmed_at, confirmation_token, recovery_token,
    email_change_token_new, email_change,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  ) values (
    v_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'pro_' || pg_catalog.encode(extensions.gen_random_bytes(10), 'hex') || '@selfhost-pro.invalid',
    true, '2999-01-01T00:00:00Z',
    pg_catalog.now(), '', '', '', '',
    pg_catalog.jsonb_build_object('provider', 'saker_selfhost_pro',
                                  'providers', pg_catalog.jsonb_build_array('saker_selfhost_pro')),
    pg_catalog.jsonb_build_object('username',
      'pro_' || pg_catalog.encode(extensions.gen_random_bytes(10), 'hex')),
    pg_catalog.now(), pg_catalog.now()
  );
  insert into private.selfhost_pro_customers (customer_id, user_id)
  values (v_id, v_user);
  -- Nobody can find or follow the stand-in.
  update public.user_profiles as up
     set is_public = false
   where up.id = v_user;
  return v_user;
end;
$function$;

revoke all on function saker_semantic.billing_resolve_customer(text)
  from public, anon, authenticated, service_role;
revoke all on function saker_semantic.billing_selfhost_account(text)
  from public, anon, authenticated, service_role;
grant execute on function saker_semantic.billing_resolve_customer(text) to saker_semantic;
grant execute on function saker_semantic.billing_selfhost_account(text) to saker_semantic;
