# Document guide

As of 2026-11-27, `origin/main` at `2674d3dd`.

Which existing documents to trust for what, and the statements that no longer match the code.
Nothing in the existing documents was changed; the corrections are listed for a later pass.

## Current

| Document | Covers |
| --- | --- |
| `AGENTS.md`, `CLAUDE.md` | The Next.js 16 warning for anyone writing code here |
| `docs/OPS_RUNBOOK.md` | Every `/ops` page, the audit log, the health page |
| `docs/DATABASE_TYPES.md` | The schema snapshot and `npm run check:db` |
| `docs/APP_DOMAIN_ROUTING.md` | Hosts, the Arena proxy, DNS |
| `docs/CONNECT_AI.md` | Connect AI and Sign in with Saker: set-up, security, activation |
| `docs/CONNECT_AI_RELIABILITY.md` | Timeouts, retries and clean-up behaviour |
| `docs/ACCOUNT_DELETION_RECONCILIATION.md` | How web account deletion proves each step |
| `docs/EMAIL_OWNERSHIP_ROLLOUT.md` | Verifying an existing account's email for Connect AI |
| `docs/PERFORMANCE_ENGINE_RELEASE_1.md` | Performance engine roll-out and operation |
| `docs/PROGRESSION_WEB.md` | Progression on the website |
| `docs/SAKER_PRODUCT_UI_CONTRACT.md` | Visual rules for the logged-in product (see the correction below) |
| `docs/WEB_HYDRATION_DEBUGGING.md` | The time-zone hydration bug and how the Playwright suite guards it |
| `docs/STORE_PRIVACY_ANSWERS_PRO.md` | Draft store privacy answers for Saker Pro; owner enters them by hand |
| `docs/CODEX_MCP_SUPABASE.md` | Where an agent's Supabase MCP configuration belongs |
| `public/.well-known/README.md` | Rules for the app-link files |
| `vendor/README.md` | Provenance of the vendored API client and SheetJS |

## Arena documents

Accurate for Arena, which is a separate project and hidden by default:
`docs/ARENA_CSP.md`, `ARENA_OFFICIAL_EVENT_CONTRACT.md`, `OPS_ARENA_OFFICIAL_EVENTS.md`,
`ARENA_LIVE_QA_ACCOUNT_SETUP.md`, `SAKER_FRIENDS_SOCIAL_FOUNDATION.md`.

## Historical

| Document | What it is |
| --- | --- |
| `docs/SAKER_MCP_V0_1.md` | A nine-line pointer to `CONNECT_AI.md` |
| `docs/APP_HUB_HOME_PLAN.md` | The plan for the `app.saker.fit` dashboard. It was built |
| `docs/CONNECT_AI_AND_WEBSITE_REVIEW_2026_10_04.md`, `CONNECT_AI_REVIEW_DEPENDENCIES_2026_10_04.json` | A review from October 4, before the fixes |
| `docs/SECURE_RELIABILITY_REMEDIATION_2026_10_04.md` | The fixes that followed that review |
| `docs/CONNECT_AI_ACCEPTANCE.md` | Live acceptance evidence from October 4 |
| `phase0/audits/` | Early audit plans |

## Out of date: specific corrections

### `README.md`

The README is titled "Saker Website Ops" and is mostly about the event badge generator. It does not
say what the site is, how to run it, or how it deploys.

| It says | Now |
| --- | --- |
| Opens with "Saker MCP candidate" | Connect AI is live and has its own document |
| Platform domains: "Builder and Arena" | The logged-in product has 12 sections; Arena is hidden by default |
| Nothing on set-up, environment, tests or deployment | See [Operations](OPERATIONS.md) |

Suggested shape: one paragraph on what the site is, a link to this handbook, how to run it, then
the badge generator section moved into `docs/` as its own page.

### `docs/SAKER_PRODUCT_UI_CONTRACT.md`

| It says | Now |
| --- | --- |
| Rail items: Dashboard, Builder, Arena, Calendar, Activities, Settings | Dashboard, Builder, Arena (when on), Calendar, Activities, Strength, Body, Trends, Assistant, Import & export, Settings, plus Performance and Progression (`saker-app-shell.tsx`) |

### `docs/APP_DOMAIN_ROUTING.md`

| It says | Now |
| --- | --- |
| "The Arena rewrites are intentionally unconditional" | They exist only when `NEXT_PUBLIC_SAKER_ARENA_ENABLED=true`; otherwise `/arena` is a 404 |
| Lists Calendar, Activities and Settings as the platform routes | Twelve sections exist |

### `docs/CONNECT_AI.md`

Its opening status paragraph is dated October 4 and says not to call the product done until the
live matrix passes. Later sections record Sign in with Saker (November 7). The document would be
easier to trust with one current status line at the top saying which authorization mode production
runs and what remains open.

### `docs/PERFORMANCE_ENGINE_RELEASE_1.md` and `docs/PROGRESSION_WEB.md`

Both are accurate. Neither mentions the read-only Event Passport section on the Performance page
(`lib/passport/passport-data.ts`), which has no document of its own.

### Code comments

- `lib/assistant/saker-pro.ts` says "Saker Pro is sold only in the Saker app; the website has no
  checkout." Since the owner decision of 2026-11-21, `/pro` and `lib/pro/checkout.ts` are the
  Android checkout.

## Things with no document

- The Builder: how a plan compiles, what publishing writes, and the template architecture. The code
  is in `builder/`, `lib/plans/` and `lib/templates/`; the only prose is in migration comments and
  tests.
- The importers at `/migrate`: file formats accepted, matching rules, limits.
- The website assistant, apart from what `CONNECT_AI.md` covers for MCP.
- Local set-up and the list of environment variables. [Operations](OPERATIONS.md) now has both.
- The data export format (`lib/data-export/manifest.ts` lists every source and every deliberate
  exclusion, and is the best reference).

## Suggested order for the clean-up

1. Rewrite `README.md` and link this handbook.
2. Add `.env.example` with the variable names from [Operations](OPERATIONS.md) and no values.
3. Add a current status line to `CONNECT_AI.md`.
4. Fix the rail list in the UI contract and the Arena wording in the routing document.
5. Move the dated October 4 review files and the finished plan into `docs/archive/`.
6. Write a Builder document, since it is the largest feature without one.
