# Arena Live QA Account Setup

BB-7 uses an admin-only seed script for repeatable authenticated Arena beta QA. It prepares two Saker accounts, resets their A/B friend state, and creates one planned workout fixture owned by QA account A.

Target project unless changed: `yhjrpgjglzzwgzvffjmv`.

The script uses service-role access only for setup data. It does not add RLS policies, grant browser roles new access, create public user enumeration, or write Arena telemetry.

## Safety Rules

Never commit passwords, OTPs, magic links, Supabase service-role keys, or Playwright storage-state files. Keep `SUPABASE_SERVICE_ROLE_KEY` server-only; never rename it with a `NEXT_PUBLIC_` prefix and never expose it to browser or Vite code.

Generated storage states are written under `.auth/`, which is gitignored.

## Seed Accounts And Fixture

Required environment:

```bash
export SUPABASE_URL="https://yhjrpgjglzzwgzvffjmv.supabase.co"
export SUPABASE_SERVICE_ROLE_KEY="<server-only service-role key>"
export QA_ARENA_A_EMAIL="<qa account A email>"
export QA_ARENA_B_EMAIL="<qa account B email>"
export SAKER_QA_SEED_CONFIRM="arena-live-qa"
```

Optional:

```bash
export QA_ARENA_WORKOUT_DATE="2026-05-25"
```

Run a dry run first:

```bash
node scripts/seed-arena-live-qa.mjs --dry-run
```

Seed the live QA data:

```bash
node scripts/seed-arena-live-qa.mjs
```

The script creates or updates:

- account A handle: `qa_arena_a`, display name: `QA Arena A`, units: `imperial`
- account B handle: `qa_arena_b`, display name: `QA Arena B`, units: `metric`
- `user_profiles`, legacy `profiles`, `user_settings`, and `user_privacy_settings`
- friend search, Arena invite, and Arena presence privacy opt-ins
- no A/B rows in `user_follows` or `user_blocks`
- planned workout: `QA Arena Endurance 20`

The script prints redacted account IDs and the planned workout fixture ID. Use the fixture as:

```text
/arena?workoutId=<planned_workout_fixture_id>
```

## Reset Friend State

Run the seed script again before the friend-flow test. It deletes only A/B rows from `user_follows` and `user_blocks`, so A starts from a known state:

- A can search exact handle `@qa_arena_b`
- A can send a friend request
- B can accept
- A can invite B from an Arena room lobby

## Planned Workout Shape

The fixture is a current `planned_workouts` row owned by `qa_arena_a`:

- title: `QA Arena Endurance 20`
- `workout_type`: `run`
- `duration_minutes`: `20`
- `target_distance_m`: `null`
- segments in `planned_workout_steps`:
  - Warmup 5 min
  - Steady 10 min
  - Cooldown 5 min

The script uses the existing planned workout tables and does not create any Arena-only fixture table.

## Playwright Storage States

After seeding, generate browser storage states with admin-generated magic links. The helper does not print the magic links.

```bash
export SUPABASE_URL="https://yhjrpgjglzzwgzvffjmv.supabase.co"
export SUPABASE_SERVICE_ROLE_KEY="<server-only service-role key>"
export QA_ARENA_A_EMAIL="<qa account A email>"
export QA_ARENA_B_EMAIL="<qa account B email>"
export SAKER_QA_SEED_CONFIRM="arena-live-qa"
export ARENA_QA_APP_URL="https://app.saker.fit"

node scripts/create-arena-storage-states.mjs
```

Default outputs:

```text
.auth/arena-a.json
.auth/arena-b.json
```

If needed, override paths:

```bash
export QA_ARENA_A_STORAGE_STATE=".auth/arena-a.json"
export QA_ARENA_B_STORAGE_STATE=".auth/arena-b.json"
```

Use them in Playwright:

```ts
test.use({ storageState: ".auth/arena-a.json" });
```

If the storage-state helper redirects anywhere other than `/arena`, confirm the Supabase Auth redirect allow-list includes `https://app.saker.fit/arena`, then rerun the helper.

## Manual Dashboard Fallback

If service-role seeding is not acceptable for a target environment:

1. In Supabase Auth, create two users with the emails assigned to QA A and QA B. Confirm email or verify that magic-link login works.
2. In `public.user_profiles`, upsert rows for both auth user IDs with `username`, `display_name`, `unit_system`, `timezone`, and `is_public = false`.
3. In `public.user_settings`, upsert matching unit preferences.
4. In `public.user_privacy_settings`, set `activity_visibility = 'friends'`, `arena_presence_visible = true`, `allow_friends_arena_invites = true`, and `allow_friend_search_by_handle = true`.
5. Delete any A/B pair rows from `public.user_follows` and `public.user_blocks`.
6. Upsert the `QA Arena Endurance 20` `planned_workouts` row owned by QA A, then replace its `planned_workout_steps` with the three segments above.
7. Record only the planned workout ID in the QA run notes.

## Verification

Run:

```text
supabase/verification/arena_live_qa_accounts.sql
```

Check that:

- both profiles exist and the auth users have confirmed email
- unit systems are A `imperial` and B `metric`
- friend search and Arena invite privacy flags are enabled
- friend RPCs exist and anon/public execute grants are revoked
- A/B friend and block state is reset before friend-flow QA
- A can exact-handle search `@qa_arena_b`
- RLS is enabled on profiles, privacy, friendship, and planned workout tables
- the planned workout fixture exists, belongs to QA A, and has all three segments
