# Ops Arena Official Events

Official Arena event creation lives in Saker ops at `/ops/arena/events`. The
user-facing Arena client should only browse visible `public_listed` events,
register or join when allowed, spectate, and view results.

## Admin Authorization

The route uses the existing ops gate:

- pages call `requireAdminPage("/ops/arena/events")`
- mutations use `runAdminMutation`, which calls `requireAdminAction`
- admin identity is backed by `public.user_roles` and `public.is_admin(auth.uid())`
- anonymous Supabase users are treated as signed out by `requireUser`

Privileged mutations use `createSupabaseAdminClient()` from server-only code.
`SUPABASE_SERVICE_ROLE_KEY` remains server-only and must not be exposed with a
`NEXT_PUBLIC_` prefix.

## Schema And RLS

Migration `20260525155151_arena_official_event_contract_v1.sql` is the
authoritative v1 official Arena event contract migration. It creates or backfills:

- `arena_worlds`: approved Arena world catalog
- `arena_events`: durable official event metadata
- `arena_event_waves`: optional wave metadata
- `arena_event_entries`: durable registrations
- `arena_event_results`: durable results

Normal users can read events only when `visibility` is `public_listed` and
`status` is visible/joinable. Draft and cancelled events are hidden from normal
public reads. Participants can read events they registered for. Normal browser
clients do not receive insert/update/delete grants for `arena_events`,
`arena_event_waves`, or `arena_event_results`.

Registrations are durable rows in `arena_event_entries`. Result writes are for
server or arena-realtime owned paths only; authenticated and anonymous clients
receive read grants, not write grants, on `arena_event_results`.

## Event Lifecycle

Ops can create an event as `draft`, edit metadata, create waves, publish it to
`registration_open`, close it, or cancel it. New ops-created events reject
non-canonical role/status/visibility values instead of silently mapping aliases.

Recommended lifecycle:

1. Create a draft with world, title, description, route projection, denormalized
   distance/duration, start time, capacity, visibility, supported device roles,
   and optional registration/lobby-open times.
2. Add waves if the official race has staggered starts.
3. Publish when users may register; the publish action moves status to
   `registration_open` and visibility to `public_listed`.
4. Move to `closed` after durable results have been written.
5. Use `cancelled` only for events that should not remain publicly discoverable.

The EVT-1 fixture for this path lives at
`test/fixtures/arenaOfficialEvent.fixture.ts` and mirrors
`saker_connect/src/features/arena/officialEvents/__fixtures__/arenaOfficialEvent.fixture.ts`.
It is `Official Saker 5K`, `saker_coastal_circuit`, `event_fixed`, 5,000 m,
future scheduled start, registration/lobby times before start,
`registration_open`, `public_listed`, and roles `bike`, `treadmill`,
`spectator`.

## Arena Read Path

This repo does not own the user-facing Arena app. `app.saker.fit/arena` is still
proxied to the separate `saker_connect` deployment. Arena should read only
published `public_listed` event metadata through Supabase RLS or a future public API that
preserves the same visibility rules. Draft/admin-only events must not appear in
Arena browsing.

Arena should display the official event card with world, distance, start time,
and supported roles. Join/spectate actions are enabled only when event
visibility/status and role support allow registration. Arena must not expose
official event creation UI.

## arena-realtime Relationship

Postgres stores durable metadata, registrations, and final results. It must not
be used for high-frequency live state. During active official events,
`arena-realtime` owns countdown, start, finish, live ranking, and timing state.
No device or hardware control paths are part of this ops surface.

If `arena-realtime` is unavailable, Arena may show detail/registration state or a
disabled official join path, but it must not fake an official start, live
rankings, or results.

## Live Smoke QA

1. In ops, create `Official Saker 5K` using `saker_coastal_circuit`, 5,000 m,
   future scheduled start, registration/lobby times before start, status
   `draft`, visibility `private`, and roles `bike`, `treadmill`, `spectator`.
2. Publish it. Confirm the row becomes `registration_open` and `public_listed`.
3. Open `app.saker.fit/arena` and verify the card appears with world, distance,
   start time, and supported roles.
4. Verify the user can view/register/join when realtime is configured, or sees
   disabled/unavailable official timing when realtime is not configured.
5. Verify the spectator path appears only when `spectator` is in
   `supported_device_roles`.
6. Verify Arena has no official event creation control.

## Environment

Required existing server variable:

- `SUPABASE_SERVICE_ROLE_KEY`

Optional server variable:

- `SAKER_ARENA_WORLD_IDS`: comma-separated approved world IDs used by server-side
  validation in addition to the seeded `arena_worlds` defaults.

See `docs/ARENA_OFFICIAL_EVENT_CONTRACT.md` for the cross-repo contract,
route-projection source-of-truth rule, backfill behavior, and RLS notes.
