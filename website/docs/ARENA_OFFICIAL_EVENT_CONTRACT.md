# Arena Official Event Contract

EVT-0 defines the v1 official Arena event contract shared by `saker_website`
and `saker_connect` without merging repos or adding a shared package.

## Ownership

`saker_website` owns official event creation and the production Supabase
migration for the official event tables:

- `supabase/migrations/20260525155151_arena_official_event_contract_v1.sql`

`saker_connect` consumes official event rows and mirrors the TypeScript contract.
Its older W-4 event migration is superseded for the table contract and remains
only as historical Arena runtime/RPC context for deployments that already
applied it.

## Contract

Website mirrors the contract in:

- `lib/arena/officialEventContract.ts`

Connect mirrors it in:

- `src/features/arena/officialEvents/officialEventContract.ts`

Canonical values:

- statuses: `draft`, `scheduled`, `registration_open`, `lobby_open`, `staging`,
  `active`, `finishing`, `results`, `closed`, `cancelled`
- visibility: `private`, `invite_code`, `friends`, `public_listed`
- device roles: `bike`, `treadmill`, `spectator`
- event-capable worlds: `saker_city_loop`, `saker_coastal_circuit`

Ops-created events must use only canonical statuses, visibility values, and
device roles. Legacy row normalization/backfill may still map old values such as
`runner/run` to `treadmill` and `rider/ride` to `bike` so existing data remains
readable.

## EVT-1 Fixture

The cross-repo smoke fixture is:

- `test/fixtures/arenaOfficialEvent.fixture.ts`
- `saker_connect/src/features/arena/officialEvents/__fixtures__/arenaOfficialEvent.fixture.ts`

It represents `Official Saker 5K`, an ops-created `public_listed`
`registration_open` event in `saker_coastal_circuit` with an `event_fixed`
`route_projection`, a 5,000 m finish, future schedule, and supported roles
`bike`, `treadmill`, and `spectator`.

## Route Projection

`route_projection` is the source of truth for official distance, duration, lap,
and finish behavior. `distance_meters` and `target_duration_seconds` are
denormalized admin/query columns derived from `route_projection`; they must not
drive Arena finish behavior.

Ops creates canonical official events with `route_projection`. Connect treats
rows without a valid `route_projection` as unavailable instead of using
denormalized fields as an adapter.

Arena cards use the fixture shape directly: world, scheduled start, 5,000 m
distance, and supported roles are displayed from the canonical row/wave data.
Join/spectate controls require `public_listed` plus `registration_open` or
`lobby_open`; drafts remain hidden by public RLS and scheduled rows can be shown
without enabling registration actions.

## Runtime Boundaries

Website ops creates official event metadata and waves. Connect/Arena browses,
joins, spectates, and displays results. `arena-realtime` owns live official
countdown, start, finish detection, rankings, waves/shards, spectator feeds, and
server-owned result handoff.

Postgres stores durable metadata, registrations, and final result summaries
only. High-frequency route progress, telemetry, participant snapshots, and live
rankings must stay out of Postgres. No treadmill speed commands or cloud
hardware-control path are part of this contract.

If `arena-realtime` is missing or disabled, Arena must show official timing and
ranking as unavailable. It may render an unofficial social fallback room, but it
must not synthesize an official start, live ranking, or result.

## Migration And Backfill

Migration `20260525155151_arena_official_event_contract_v1.sql` creates missing
event tables, adds missing canonical columns, preserves existing rows, maps old
Website world ids to approved Connect world ids, maps `runner/run` to
`treadmill`, maps `rider/ride` to `bike`, backfills `route_projection` from
legacy distance/duration/world columns, and backfills denormalized distance and
duration from `route_projection`.

## Security

Normal users cannot insert, update, or delete official event metadata or event
results. Browser clients receive read grants only for visible public official
events/results, plus registration insert grants for their own `arena_event_entries`
when registration is open. Result writes are service-role-only through
`record_arena_event_result`, which is intended for `arena-realtime`.

Service-role keys remain server-only and must never use a `NEXT_PUBLIC_` name.
