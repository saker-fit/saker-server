# Operations

As of 2026-11-27, `origin/main` at `2674d3dd`.

## Running it locally

```bash
npm ci --ignore-scripts
npm run build:api-client   # once after install; the vendored client ships no built output
npm run dev                # http://localhost:3000
```

Node 24 is required (`engines` in `package.json`). `@saker/api-client` resolves to
`vendor/api-client/client/dist/`, which is not committed, so pages that use it (the assistant,
settings) fail to resolve until it is built. `npm run build` does this itself (`prebuild` runs
`npm run build:api-client`); `npm run dev` does not.

There is no `.env.example` in the repository. The minimum for a local run is the two Supabase
values; put them in `.env.local`, which is git-ignored:

```env
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
```

The Next.js version here has breaking changes from older ones. `AGENTS.md` requires reading the
relevant guide in `node_modules/next/dist/docs/` before writing code.

## Environment variables

Set in Vercel. `NEXT_PUBLIC_` values are compiled into the browser bundle and are public; the rest
are server only. The repository cannot show what is set in Vercel, so treat this as the list of
what the code reads.

### Core

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | The Supabase project and its publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only key for admin, account deletion and email-ownership checks. Never expose it |
| `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_BUILDER_URL` | Canonical addresses of the site, the app host and the Builder |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Cloudflare Turnstile on sign-in and sign-up |
| `SAKER_API_ORIGIN`, `SAKER_API_BASE_URI`, `SAKER_API_INSTANCE_ID`, `SAKER_PRIMARY_AUTH_ISSUER` | Where the Saker API is and which instance and issuer to trust |

### App download and Saker Pro

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SAKER_APP_STORE_URL`, `NEXT_PUBLIC_SAKER_APP_STORE_ID` | App Store listing and the Safari smart banner. Setting both is all it takes to go live on iPhone |
| `NEXT_PUBLIC_SAKER_PLAY_STORE_URL` | Google Play listing. Unset while Play waits |
| `NEXT_PUBLIC_SAKER_ANDROID_APK_URL` | The signed release APK. Must be https, end in `.apk`, and be on `downloads.saker.fit` or a Blob store listed exactly in `SAKER_BLOB_STORE_HOSTS` (`lib/app-download.ts`) |
| `NEXT_PUBLIC_SAKER_ANDROID_APK_VERSION`, `..._SHA256`, `..._SIZE_MB` | Shown next to the download so people can check the file |
| `NEXT_PUBLIC_SAKER_PRO_ENABLED` | `true` shows Saker Pro in the assistant |
| `REVENUECAT_WEB_PURCHASE_LINK` | The RevenueCat web purchase link (`https://pay.rev.cat/<token>`). When valid, `/pro` offers a checkout and the header shows Pro. Anything else is ignored, so a typo cannot send buyers elsewhere |
| `REVENUECAT_SECRET_API_KEY` | Server-only, sensitive. The RevenueCat secret (`sk_`) key the app's delete-account Edge Function uses. Account deletion from the website (and `/ops` retries) deletes the RevenueCat customer with it before any Saker data; unset, deletion proceeds and records `not_configured` |

Until a download variable is set, the site says "coming soon" for that platform.

### Feature switches

| Variable | Default | Effect |
| --- | --- | --- |
| `NEXT_PUBLIC_SAKER_ARENA_ENABLED` | off | `true` at build time turns on the `/arena` proxy and Arena navigation |
| `SAKER_ARENA_ORIGIN`, `SAKER_ARENA_REALTIME_ORIGIN`, `SAKER_ARENA_WORLD_IDS` | | Arena deployment and its allowed origins |
| `SAKER_PERFORMANCE_ENABLED` | on | `false` hides Performance; an emergency rollback |
| `SAKER_PERFORMANCE_DERIVED_SNAPSHOT` | off | `true` scores from the stored database snapshot, not the TypeScript engine |
| `SAKER_PROGRESSION_ENABLED` | | Progression switch (`lib/progression/feature.ts`) |
| `NEXT_PUBLIC_SAKER_CANONICAL_TEMPLATE_READ`, `..._PLAN_SESSION_WRITE`, `..._PLANNED_WORKOUT_READ`, `..._WORKOUT_START` | on | Roll-back switches from the template architecture migration |

### Connect AI and rate limits

| Variable | Purpose |
| --- | --- |
| `CONNECT_AI_ENABLED` | Master switch for `/mcp` and linking |
| `CONNECT_AI_AUTHORIZATION_SERVER` | `auth0` (code default) or `saker` |
| `CONNECT_AI_ORIGIN`, `CONNECT_AI_CONNECTION_ORIGIN`, `CONNECT_AI_OAUTH_ISSUER` | Public addresses used in OAuth metadata and cookies |
| `CONNECT_AI_SIGNING_JWK`, `CONNECT_AI_PREVIOUS_PUBLIC_JWKS_JSON` | The key that signs delegated tokens, and earlier public keys during a rotation |
| `CONNECT_AI_ENCRYPTION_KEY` | Encrypts stored connection state |
| `CONNECT_AI_REDIS_URL`, `CONNECT_AI_REDIS_TOKEN`, or `CONNECT_AI_KV_REST_API_URL`, `CONNECT_AI_KV_REST_API_TOKEN` | Upstash Redis. Also backs the rate limits |
| `CONNECT_AI_CLIENTS_JSON`, `CONNECT_AI_LINK_CLIENT_ID`, `CONNECT_AI_LINK_CLIENT_SECRET` | Registered assistant clients and the linking client |
| `CONNECT_AI_AUTH0_MANAGEMENT_*` | Auth0 management access for the `auth0` mode |
| `CONNECT_AI_REQUIRE_VERIFIED_EMAIL` | Requires a verified email before a connection |

Generate signing keys with `node scripts/connect-ai-generate-keys.mjs`. Check a configuration with
`scripts/connect-ai-preflight.ts`. Detail: `docs/CONNECT_AI.md`.

## Deployment

- Vercel builds and deploys from this repository (`vercel.json`: `npm ci --ignore-scripts`, then
  `npm run build`).
- The same project serves `saker.fit`, `app.saker.fit` and `builder.saker.fit`.
- Vercel must keep `www.saker.fit` redirecting to the apex, and the apex must serve the two
  app-link files directly with no redirect.
- `saker.fit` DNS is not on Cloudflare.

## Continuous integration

One workflow, `.github/workflows/mcp-quality.yml`, on pull requests and pushes to `main`, with a
Redis service container. In order:

1. `npm ci --ignore-scripts`
2. `npm run build:api-client`
3. `npm run typecheck:mcp`, `npm run test:mcp`
4. `npm run typecheck`, `npm run lint`
5. `npm run check:db`
6. `npm test`
7. `npm run test:web-auth`
8. `npm audit --omit=dev --audit-level=high`
9. Playwright install, then `npm run test:hydration`
10. `npm run build`

`.github/workflows/secret-scan.yml` runs gitleaks (pinned version, checked against its SHA-256)
over the full history on pull requests, pushes to `main` and weekly, with the rules in
`.gitleaks.toml`. A finding means the value must be rotated at its provider; deleting it from git
is not enough. `.github/dependabot.yml` proposes grouped npm and GitHub Actions updates weekly,
14 days after each release.

## Tests

About 190 test files.

| Command | Runner | Covers |
| --- | --- | --- |
| `npm test` | Node's test runner | `tests/builder`, `tests/hevy`, `tests/badges`, `tests/security` |
| `npm run test:mcp` | Node's test runner, needs Redis | `tests/mcp`: endpoint, OAuth server, client registration, redirect trust, reliability |
| `npm run test:web-auth` | Vitest with jsdom | `tests/web-auth` (120 files): pages, actions, admin, account flows |
| `npm run test:hydration` | Playwright | `tests/hydration`: console-clean rendering of the app, assistant and Builder against a local fixture |

`tests/security` holds contract tests that read source and configuration, for example
`nextConfig.test.ts`, `policy.test.ts`, `dbDrift.test.ts` and `proCheckout.test.ts`.

## The database schema check

The website does not own its database, so it checks its code against a snapshot of production.

- `npm run check:db` reads the source and fails when a `.from()`, `.select()`, filter or `.rpc()`
  names something the snapshot lacks. It needs no database and no credentials.
- Names used on purpose before they exist go in `scripts/db-drift-allowlist.json` with a reason. An
  entry that no longer matches anything also fails, so the list cannot go stale.

Refresh the snapshot after migrations are applied to production from either repository:

1. Run `scripts/db-schema-snapshot.sql` against production, read-only, and save the JSON result.
2. `npm run db:snapshot -- <that file>`. It rewrites `lib/supabase/schema-snapshot.json` and
   `lib/supabase/database.types.ts`.
3. Commit both.

The snapshot on `main` is from 2026-11-22 at migration `20261122130000`. Production has since
gained three migrations from the app's build 78 (`race_catalog`, `medal_queue`,
`race_catalog_feed`), which are not yet in the app repository either. Nothing on the website uses
them, so the check still passes. Refresh the snapshot after that work is pushed, planned for
2026-12-04, and before writing any website code against the race catalog.

Detail: `docs/DATABASE_TYPES.md`.

## Website-side migrations

`supabase/migrations/` has 27 files, from March to July 2026: official events and badges, Hevy
import hardening, flagged-food review, the unified template architecture, planned-workout targets,
app hub privacy and friend presence, account privacy, Arena official events, friends, settings
persistence, activity and plan linking, and the performance engine.

Newer database work for the website has been written in the app repository's migrations instead,
for example `20261107120002_web_builder_atomic_persistence.sql`. Before adding a migration here,
decide which repository owns it, and never edit an applied file.

The app repository is the only migration source for production. Three of the files here grant
more than production does (public `profile-avatars` bucket, anonymous `resolve_event_share_token`,
`official_events` read `using (true)` and an `is_admin(uid)` that answers for any uid).
`20261205040000_neutralize_website_only_migrations.sql` undoes them when the folder is replayed
locally; never push this folder to production. See `supabase/README.md`.

## Routine tasks

### Publish a new Android APK

1. Build and sign it in the app repository (`scripts/release/build_release.sh`).
2. Upload the file to `downloads.saker.fit`, or to Saker's Vercel Blob store after adding its exact hostname to `SAKER_BLOB_STORE_HOSTS` in `lib/app-download.ts`.
3. Set `NEXT_PUBLIC_SAKER_ANDROID_APK_URL`, `_VERSION`, `_SHA256` and `_SIZE_MB` in Vercel and
   redeploy. `saker.fit/download/android` then redirects to the new file.

### Go live on the App Store or Google Play

Set the store URL variable (and the App Store id for iPhone) and redeploy. The badges, `/get-app`
and the smart banner follow with no code change.

### Update the vendored API client

Export a reviewed commit of `server/saker-api/client` from the app repository with
`scripts/vendor-saker-api-client.mjs`. `npm run build:api-client` rejects changed, missing or extra
files, so do not patch the snapshot by hand.

### App-link files

`public/.well-known/assetlinks.json` and `apple-app-site-association` make event and Connect AI
review links open the app.

- `assetlinks.json` names `com.sakerpro.saker_pro` with the owner's upload key certificate (Dec 6
  2026; the debug-certificate exception of 2026-11-12 is gone). After the first Play upload, add the
  Play App Signing certificate from Play Console App integrity. The app repository's release build
  refuses an Android release build while this file lists only the debug certificate.
- `apple-app-site-association` was still a placeholder on 2026-11-20 according to the app
  repository's status document. It must name `<TeamID>.com.sakerpro.sakerPro` with `/event/*` and
  `/connect-ai/review/*` (device QA row DQA-175).
- The app claims only `/connect-ai/review/` and `/event/`. Sign-in, OAuth and password reset stay
  in the browser.

### Admin work

`docs/OPS_RUNBOOK.md` covers every `/ops` page, how to read the audit log, and what to do when the
health page reports a problem.

### Add a blog post

Add an entry to `blog/blogData.ts`.

### Regenerate assets

| Command | Output |
| --- | --- |
| `npm run generate:hevy` | Hevy exercise-matching artifacts |
| `npm run generate:state-outlines` | State outlines for event badges |
| `npm run generate:badge-examples` | Example event badges |
| `node scripts/generate-og-image.mjs` | Link-preview image |

## What has no automation yet

- No error-tracking service. Server and browser errors are written as structured log lines
  (`instrumentation.ts`, `/api/diagnostics`) and read in Vercel's logs.
- No scheduled check of the live site.
- No `.env.example`.
