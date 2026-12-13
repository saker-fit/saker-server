# Progression on the website (PROG-06)

Merged to `main` on 2026-11-12. The server side (XP engine, server badges, RPCs)
lives in the app repository: `docs/PROGRESSION_SYSTEM.md` and
`docs/PROGRESSION_CLIENT_CONTRACT.md` (schema_version 1). Its RPCs are live in
production (checked 2026-11-13: `get_my_progression`, `get_my_badges`,
`get_my_xp_events` and `get_progression_rules` exist and are callable by signed-in users).

## What the website shows

- `/progression` (signed in): Saker Level hero with rank title and XP bar,
  Run / Ride / Strength / Move levels, this week's XP by discipline and source,
  consistency, closest badge tiers, the itemised XP ledger (keyset paging,
  optional 0 XP rows), badges with tiers, and "How XP works" rendered from
  `get_progression_rules().config`. An earned tier whose XP the server withholds
  until a device-recorded activity qualifies (`get_my_badges` tier
  `xp_pending_evidence`) says "XP pending a device-recorded activity" instead of
  its XP.
- Platform navigation: "Progression", next to Performance.
- Performance overview: a "Saker Level N · Title" chip linking to `/progression`.
- Athlete Card PNG (`POST /api/performance/athlete-card`): optional
  `includeLevel` (default `true`) adds the level and title. The dialog offers the
  option only when the account has a ready progression.
- Athlete profile export (`POST /api/athlete-profile/export`): a `progression`
  section marked `derived: true, read_only: true` with levels, earned badge
  tiers (each with `xp` and `xp_pending_evidence`) and the ledger for the 84-day training window (newest first, at most
  1,000 rows, no `id` / `source_ref` / source ids).

## Data access

All reads are PostgREST RPCs through the signed-in user's Supabase session
(`createSupabaseServerClient`), never the service role:
`get_my_progression`, `get_my_xp_events`, `get_my_badges`,
`get_progression_rules`. Code: `lib/progression/` (`rpc.ts` calls and
missing-function detection, `model.ts` normalisation and display helpers,
`progression-data.ts` page loader, `export.ts` export section).

## If the RPCs are missing

`PGRST202`, `42883` or HTTP 404 means "progression unavailable":

- `/progression` shows a neutral "not available yet" notice;
- the Performance chip and Athlete Card level are omitted;
- the export sets `progression: null` without a partial-export note.

Other failures show a retry notice on the page, omit the level elsewhere, and
add the `progression_export_unavailable` note to the export. Nothing throws.

`SAKER_PROGRESSION_ENABLED=false` (server-only) hides the navigation entry,
makes `/progression` a 404, keeps the level off the Athlete Card (whatever
`includeLevel` says) and leaves the export's `progression` section `null`
without calling the progression RPCs. It defaults to on.

## Not done here

- **Connect AI / MCP `get_my_profile` level fields.** MCP and assistant tools
  call the Saker API with a delegated API token, not a Supabase session, so
  they cannot call the progression RPCs directly. This needs the Saker API
  `progression` resource and capability (`GET /api/v1/progression`,
  `progression_v1`, contract section 11), then a re-vendored
  `@saker/api-client`, then the tool change. None of that is deployed.
- Public `/u/<username>` profile level (out of scope; waits on the app-link
  identity fix).
- Friends leaderboard and other athletes' levels (`get_user_progression`,
  `get_progression_leaderboard`) are not used on the website yet.
