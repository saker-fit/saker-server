# Saker Website Ops

## Saker MCP candidate

Connect AI provides account linking, semantic MCP reads, and reviewed Builder plan changes behind a closed activation gate. See [Connect AI setup, security and live acceptance status](docs/CONNECT_AI.md). The official API client is included as an unmodified, hash-verified source snapshot; installs need no private submodule or cross-repository token.


## Platform Domains

`app.saker.fit` is the canonical logged-in platform domain for Builder and Arena.

- Builder: `https://app.saker.fit/builder`
- Arena: `https://app.saker.fit/arena` (hidden by default; see below)

### Arena visibility

Arena is hidden from users unless `NEXT_PUBLIC_SAKER_ARENA_ENABLED=true` is set at build time
(`lib/arena/feature.mjs`). While hidden, the `/arena` rewrite to the Arena app is removed (so
`/arena` returns 404), and no Arena navigation, dashboard/calendar/activities entry points, friend
presence or Arena privacy toggles render. Admin Arena event pages under `/ops/arena/events` stay
reachable by URL for admins, with a banner. The separately deployed Arena app itself is not
affected by this flag; protect it at its own deployment if it must be unreachable.

See [docs/APP_DOMAIN_ROUTING.md](docs/APP_DOMAIN_ROUTING.md) for Vercel ownership, DNS setup, and Arena proxy/base-path notes.

## Event SVG Badge Generator

### Overview
The `/ops` admin panel includes deterministic SVG badge generation for Saker event records and
external event records.

- API route: `POST /api/ops/events/[id]/generate-badge`
- Request body: `{ "force": true | false }`
- Storage bucket: `event-badges`
- Upload path: `official/{event_id}/badge_v{style_version}_{badge_hash}.svg`
- Canonical URL target: `official_events.official_svg_url`

The badge renderer emits fixed, reusable 5:2 dark-theme SVG templates that:

- inline the real `logo-mark.svg` / `logo-mark-white.svg` brand paths
- support `official_dark` and `external_dark` badge families
- keep external wording copy-safe (`EVENT RECORD`, `LOGGED IN SAKER`, `RECORDED IN SAKER`)
- optionally render a footer disclaimer for export/share contexts
- support a small mapped state-outline library behind the Saker logo

### Determinism
Badge generation computes a seed hash from resolved event fields and badge controls.

If all seed inputs are unchanged, badge output is unchanged:

- same `badge_hash`
- same SVG bytes
- no-op update when `force=false` and existing URL/hash already match

### Badge Style Version
Use `official_events.badge_style_version` to intentionally invalidate prior outputs.

- Increment `badge_style_version` to force a new hash and file path even if event data is unchanged.
- Keep version between `1` and `99`.

### Regeneration Behavior
`Regenerate Badge` in `/ops/events/[id]` calls the API route with `force=true`.

Server workflow:
1. Authenticates user via cookies.
2. Verifies admin via `public.is_admin(auth.uid())`.
3. Resolves inherited year/location/sport label/distance label.
4. Generates deterministic SVG.
5. Uploads to Supabase Storage.
6. Updates `official_svg_url`, `badge_hash`, `badge_style_version`, `badge_config`.

If an existing `official_svg_url` points to an external host, it is preserved as `metadata.source_svg_url`.

### Preview QA (Black vs Checkerboard)
Badge preview panel provides a toggle and local SVG export tools:

- `Black` uses literal `#000000` (matches Saker app background).
- `Checkerboard` adds a subtle dark checker to inspect transparency.
- `Copy SVG Output` copies the live inline SVG generated from the admin form.
- `Download SVG` saves the same deterministic local preview bytes as an `.svg` file.

Use both modes to verify templates do not accidentally include a white tile background.

## Connect AI

See [Connect AI implementation, setup and acceptance](docs/CONNECT_AI.md).
