# Architecture

As of 2026-11-27, `origin/main` at `2674d3dd`.

## Stack

| Layer | Choice |
| --- | --- |
| Framework | Next.js 16.4 (App Router), built with webpack (`next build --webpack`) |
| UI | React 19, Tailwind CSS 4, `lucide-react` icons, Space Grotesk |
| State | Server components by default; Zustand for the Builder |
| Data | Supabase (`@supabase/ssr`, `@supabase/supabase-js`), typed from a production schema snapshot |
| Saker API client | `@saker/api-client`, vendored from the app repository under `vendor/api-client/` |
| MCP | `@modelcontextprotocol/server` |
| Validation | Zod |
| Files | `@garmin/fitsdk` for FIT, SheetJS (`xlsx`, vendored tarball) for spreadsheets, `sharp` for images |
| Runtime | Node 24 on Vercel |

## One application, two hosts

| Host | Serves |
| --- | --- |
| `saker.fit` | Public site, sign-in, importers, `/pro`, `/mcp` and OAuth, `/ops`, the app-link files |
| `app.saker.fit` | The logged-in product. `/` is rewritten to `/dashboard` |
| `builder.saker.fit` | Permanent redirect to `https://app.saker.fit/builder` |

Both hosts are the same Vercel project and the same code, so every path exists on both. The host
only changes what `/` shows. Host rules are in `lib/security/policy.mjs` (`isAppHost`,
`shouldServeAppDashboard`) and `next.config.mjs`.

Arena: when `NEXT_PUBLIC_SAKER_ARENA_ENABLED=true` at build time, `/arena` and `/arena/*` are
rewritten to the separate Arena deployment (`SAKER_ARENA_ORIGIN`, default
`https://saker-connect.vercel.app`). When it is off, which is the default, `/arena` is a 404 and no
Arena navigation renders. Detail: `docs/APP_DOMAIN_ROUTING.md`.

## The request path

`proxy.ts` runs on every request except `/mcp` and `/.well-known/*`, which pass straight through, and
real static locations (`/_next/static`, `/_next/image`, `/media/`, root metadata files), which its
matcher skips. It never skips by file extension, so every page gets the document CSP.

1. It decides whether this is a document request and, if so, creates a nonce and builds the Content
   Security Policy. Builder pages may use style attributes; Arena pages get their own policy.
2. It refreshes the Supabase session cookie (`updateSession` in `lib/supabase/server.ts`). A
   refreshed session is forwarded within the same request and marked `no-store`.
3. On `app.saker.fit/` it rewrites to `/dashboard`.
4. It sets the static security headers on the response. `/auth/*` responses also get
   `Referrer-Policy: no-referrer` and `Cache-Control: private, no-store`.

`next.config.mjs` sets the same static headers for all paths, cache rules for link-preview images,
and the content type and short cache for the two app-link files.

## Sign-in

- Accounts are Supabase Auth accounts, the same ones the mobile app uses. A person signs in on the
  web with the email and password they use in the app.
- Sessions are cookies managed by `@supabase/ssr`. Server code gets a client bound to the request's
  cookies with `createSupabaseServerClient()`.
- Sign-up and sign-in pass Cloudflare Turnstile (`lib/auth/turnstile.ts`,
  `components/auth/TurnstileWidget.tsx`).
- Terms acceptance is recorded at sign-up (`lib/auth/legal-acceptance.ts`), and the password policy
  is enforced in `lib/auth/password-policy.ts`.
- Sensitive work first checks that the session is still live for the account through the database
  function `saker_account_access_allowed` (`lib/auth/live-access.ts`).
- Admin pages check the admin role (`lib/auth/admin.ts`, `isAdmin.ts`) in `app/ops/layout.tsx` and in
  every page, action and admin route. The role counts only on a session that passed a second factor
  (Supabase TOTP, `aal2`); an admin on a password-only session is sent to `/ops/mfa` to enrol or
  verify an authenticator. TOTP MFA must be enabled in Supabase Auth.
- Sign-in failures caused by the sign-in service being down are reported as temporary, not as
  "signed out" (`lib/auth/session.ts`).

## Reading and writing data

The website has no database of its own. Tables, columns and functions are defined in the app
repository's migrations, plus the 27 migrations in this repository's `supabase/migrations/`.

### Three kinds of access

| Access | Used for | Where |
| --- | --- | --- |
| The signed-in person's session, under row-level security | Almost everything: dashboards, Builder, settings, imports, exports, progression | `lib/supabase/server.ts`, `browser.ts`, `typed.ts` |
| The service role (`SUPABASE_SERVICE_ROLE_KEY`), server only | Admin reads and changes, account deletion, the email-ownership check, storing a generated event badge | `lib/supabase/admin.ts`, used by `lib/admin/client.ts`, `lib/admin/mutate.ts`, `lib/account-deletion/delete-account.ts`, `lib/auth/email-ownership.ts`, `app/api/ops/events/[id]/generate-badge/route.ts` |
| The Saker API, with the person's token or a delegated token | Assistant reads and changes, MCP tools, AI connections | `lib/assistant/server.ts`, `lib/mcp/endpoint.ts`, `lib/connect-ai/` |

The service-role key must never reach browser code. Only the six files above create an admin
client; adding a seventh deserves a review.

### Page data pattern

Each logged-in page has a loader in `lib/<area>/<area>-data.ts` that runs on the server with the
person's session, and a model file that turns rows into what the page shows. Examples:
`lib/strength/strength-data.ts` and `model.ts`, `lib/body/body-data.ts`,
`lib/progression/progression-data.ts`.

A failed read is shown as "could not load", never as zero. `lib/imports/import-centre-data.ts`
returns `null` for a count it could not read for exactly this reason.

### Writes

- Most writes are server actions next to their page.
- JSON routes that write check the request's origin and read a bounded body
  (`lib/security/mutations.ts`).
- Builder publishing validates the payload with Zod (`builder/publishPayload.ts`) and saves
  atomically through a database function.
- Admin changes write a `pending` audit entry before running and settle it afterwards
  (`lib/admin/mutate.ts`).

### Knowing the schema

Because the schema is defined elsewhere, the website keeps a snapshot of production's public schema
in `lib/supabase/schema-snapshot.json` and generates `lib/supabase/database.types.ts` from it.
`npm run check:db` fails when code names a table, column or function the snapshot does not have.
The snapshot on `main` was captured on 2026-11-22 at migration `20261122130000`.
Detail: `docs/DATABASE_TYPES.md` and [Operations](OPERATIONS.md#the-database-schema-check).

## Security

| Control | Where |
| --- | --- |
| Content Security Policy with a per-request nonce; violation reports to `/api/csp-report` | `lib/security/policy.mjs`, `proxy.ts` |
| Static headers (HSTS in production, frame, referrer and permissions policies) | `buildStaticSecurityHeaders` in `policy.mjs` |
| `Cross-Origin-Resource-Policy: same-origin` on `/api/*`; `Cross-Origin-Opener-Policy: same-origin` on `/ops`, `/settings`, `/delete-account`, `/assistant` only (an assistant may run the OAuth flow in a popup and needs its opener) | `API_RESOURCE_HEADERS`, `OPENER_ISOLATED_SOURCES` in `policy.mjs`, applied in `next.config.mjs` |
| Allowed outbound origins: Supabase, the Saker API, and the three AI providers for bring-your-own-key chat | `AI_PROVIDER_ORIGINS`, `SAKER_API_ORIGIN` in `policy.mjs` |
| Rate limits per account, counted in Upstash Redis with an in-memory fallback | `lib/security/rate-limit.ts` |
| Same-origin checks and bounded bodies on writes | `lib/security/mutations.ts` |
| URL validation for anything that redirects | `lib/security/url.ts`, `lib/auth/redirect.ts`, `lib/connect-ai/redirect-trust.ts` |
| Import limits: file size, rows, cells, decompressed size, a time limit, parsing in a web worker | `lib/imports/workbook-limits.ts`, `site-pages/workers/migration.worker.ts` |
| Error reporting without personal data | `instrumentation.ts`, `instrumentation-client.ts`, `lib/security/error-report.ts` |

Rate limits on `main`: Athlete Card 5 a minute, athlete export 5, Builder writes 30, data export 2,
search 60, calendar writes 30, admin support actions 10, APK download 20.

## The MCP server and Connect AI

`/mcp` is a Model Context Protocol server over Streamable HTTP. An assistant such as ChatGPT or
Claude connects to it on the person's behalf.

1. The assistant discovers the authorization server from
   `/.well-known/oauth-protected-resource`.
2. It registers (`/oauth/register`) and sends the person to `/oauth/authorize`, then
   `/oauth/consent`, where the person signs in to Saker and chooses what to allow: training reads
   always, device health and each kind of change as opt-ins. Registration accepts only the
   standard ChatGPT and Claude connector callbacks (`lib/connect-ai/redirect-trust.ts`) or a
   loopback address on any port; any other path on an assistant's host is refused. The request
   is tied to the browser that started it by an HttpOnly cookie set at `/oauth/authorize`, so a
   forwarded consent link does not work elsewhere. Registration and authorization are rate
   limited per source and per client and fail closed (503) when Redis is unreachable.
3. Approving creates a grant in the Saker API with the person's own session and returns a
   single-use code. The assistant exchanges it at `/oauth/token`.
4. Each tool call arrives at `/mcp` with that token. The website checks scopes and limits
   (`lib/mcp/access.ts`, `limits.ts`), then calls the Saker API with a short-lived delegated token
   it signs itself. The Saker API verifies it against `/.well-known/saker-delegation-jwks`.
5. A change is always a preview first. The person approves it at `/connect-ai/review/[id]`, in the
   browser or in the app.

Connection state lives in Upstash Redis (`lib/connect-ai/store.ts`), encrypted with
`CONNECT_AI_ENCRYPTION_KEY`.

Two authorization modes exist, chosen by `CONNECT_AI_AUTHORIZATION_SERVER`: `auth0`, the code
default and the original flow, and `saker`, where saker.fit is the authorization server
("Sign in with Saker", added 2026-11-07). Which one production runs is a Vercel setting; confirm it
there. The app repository's cost plan says Auth0 is to be retired.

The MCP server, the website assistant and the app's assistant all use the same tool contract, which
is defined in the app repository (`contracts/saker-api/v1/ai-assistant-tools.json`).

Detail: `docs/CONNECT_AI.md`, `docs/CONNECT_AI_RELIABILITY.md`, and in the app repository
`docs/architecture/CONNECT_AI_BACKEND.md`.

## Code layout

| Path | Contents |
| --- | --- |
| `app/` | Routes. `(platform)/` is the logged-in product, `ops/` the admin area, `api/` JSON routes, `oauth/` and `mcp/` the assistant endpoints |
| `builder/` | The Builder's components, store and compile-and-publish logic |
| `site-pages/` | Client components for public pages (legal, migrate, blog, how it works) and the import parsers |
| `components/` | Marketing sections, the site header and footer, auth widgets, charts, shared UI |
| `lib/` | Everything that is not a component: data loaders, models, security, auth, admin, MCP, Connect AI |
| `blog/` | Blog posts as data |
| `public/` | Static media and the two app-link files |
| `supabase/migrations/` | Website-side migrations to the shared database |
| `supabase/verification/` | SQL checks for specific releases |
| `scripts/` | Build helpers, the schema check, generators, acceptance scripts |
| `tests/` | Node test suites, Vitest suites and Playwright specs |
| `vendor/` | The Saker API client snapshot and the SheetJS tarball |
| `phase0/` | Historical audit notes |
| `.agents/`, `.codex/`, `skills-lock.json` | Agent tooling, not application code |

### `lib/` by area

| Area | Directories |
| --- | --- |
| Product pages | `app-hub`, `app-calendar`, `activities`, `strength`, `body`, `trends`, `performance`, `progression`, `passport`, `settings`, `search`, `platform` |
| Builder and plans | `plans`, `templates`, `exercises` |
| Import and export | `imports`, `hevy`, `data-export`, `athleteProfileExport` |
| Assistant | `assistant`, `mcp`, `connect-ai` |
| Accounts | `auth`, `onboarding`, `account-deletion`, `profile`, `pro` |
| Admin | `admin`, `badges`, `share`, `validation` |
| Foundations | `supabase`, `security`, `data`, `arena`, and the single files `app-download.ts`, `app-links.ts`, `site-url.ts`, `qr-code.ts`, `site-preview-image.ts` |

## Design rules

`docs/SAKER_PRODUCT_UI_CONTRACT.md` fixes the look of the logged-in product: dark backgrounds
(`#0b0f14`, `#09090b`), 8px radius panels, Saker blue `#3b82f6` for primary actions, green only for
status, red only for destructive actions, and one platform rail as the only global navigation.

Its list of rail items (Dashboard, Builder, Arena, Calendar, Activities, Settings) is older than
the code, which now also has Strength, Body, Trends, Assistant, Import & export, Performance and
Progression.
