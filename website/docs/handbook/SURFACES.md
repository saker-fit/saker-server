# Surfaces

As of 2026-11-27, `origin/main` at `2674d3dd`. Every route in `app/`, grouped by who uses it.

"Signed in" means a Saker account session. Admin means an account with the admin role.

## Public site (`saker.fit`)

| Path | What it is | Source |
| --- | --- | --- |
| `/` | Marketing home page | `app/page.tsx`, `components/Hero.tsx`, `Showcase.tsx`, `AppBenefits.tsx`, `BuilderSpotlight.tsx`, `Ecosystem.tsx`, `FinalCTA.tsx` |
| `/start` | How it works | `site-pages/HowItWorks.tsx` |
| `/blog`, `/blog/[slug]` | Blog, six posts held in code | `blog/blogData.ts`, `site-pages/BlogPage.tsx` |
| `/get-app` | Where to get the app. A phone goes straight to its store when that listing is configured; otherwise it shows the options | `lib/app-download.ts`, `components/app-download/` |
| `/download/android` | Left from the dropped direct-APK plan: redirects to `/get-app` while no APK is published (production) | `app/download/android/route.ts` |
| `/pro` | Left from the dropped direct-APK plan: web checkout shows only when `REVENUECAT_WEB_PURCHASE_LINK` is set (unset in production) | `app/pro/page.tsx`, `lib/pro/checkout.ts` |
| `/privacy-policy`, `/terms-of-service`, `/refund-policy`, `/support` | Legal and support pages. The app links to these | `site-pages/` |
| `/account-deletion` | Public explanation of how to delete an account (a store requirement) | `site-pages/AccountDeletion.tsx` |
| `/delete-account` | The deletion itself, for a signed-in person | `app/delete-account/`, `lib/account-deletion/` |
| `/migrate`, `/migrate/hevy`, `/migrate/strong`, `/migrate/macrofactor` | Importers for other apps' export files | `site-pages/Migrate*.tsx`, `site-pages/csvParsers.ts`, `lib/hevy/`, `lib/imports/` |
| `/event/[id]` | Where an event link from the app lands when the app did not open it. Shows no event details; points to the app | `app/event/[id]/page.tsx` |
| `/share/event/[token]` | Public share page for an event, by token | `lib/share/` |
| `/builder`, `/plan-generator` | The training Builder (see below) | `builder/` |

## Sign-in and account pages

| Path | What it is |
| --- | --- |
| `/login` | Sign in and sign up, with Cloudflare Turnstile |
| `/auth/verify-code`, `/auth/verify-email`, `/auth/confirm-email` | Email confirmation by code or link |
| `/auth/confirm` | Handler for the emailed confirmation link. The app's sign-up email falls back to this |
| `/auth/reset-password` | Set a new password from a reset link or the emailed reset code (`?mode=request` sends the email, `?mode=code` asks for the code); accounts with an authenticator also enter its code |
| `/onboarding` | First-run setup for an account that has not finished it in the app. Each step saves as it goes |

Source: `app/login/`, `app/auth/`, `app/onboarding/`, `lib/auth/`, `lib/onboarding/`,
`components/auth/`.

## Logged-in product (`app.saker.fit`)

All of these share one shell with a side rail (`app/(platform)/_components/saker-app-shell.tsx`).
A signed-out visitor sees the shell in guest mode with a sign-in wall on locked pages. An account
that has not finished first-run setup is sent to `/onboarding` first.

| Path | Rail label | What it shows | Source |
| --- | --- | --- | --- |
| `/dashboard` (also `app.saker.fit/`) | Dashboard | The plan's current objective and preview, recent activity and records, progress snapshot | `lib/app-hub/` |
| `/builder` | Builder | Write a training program and send it to the phone. Open to guests | `builder/`, `lib/plans/`, `lib/templates/` |
| `/arena` | Arena | Proxied to the separate Arena app. Only when Arena is switched on | `next.config.mjs`, `lib/arena/` |
| `/calendar` | Calendar | Planned and completed sessions by day | `lib/app-calendar/` |
| `/activities`, `/activities/[source]/[id]` | Activities | Activity history and detail; FIT file upload | `lib/activities/` |
| `/strength`, `/strength/[exercise]` | Strength | Weekly sets, muscles trained, progress per exercise | `lib/strength/` |
| `/body` | Body | Weight, energy intake and expenditure, sleep and heart-rate trends | `lib/body/` |
| `/trends` | Trends | Training, plan and body measures for a period against the one before | `lib/trends/` |
| `/performance`, `/performance/[section]` | Performance | Athlete attributes and scores, with sections for running, cycling, strength, records and a read-only Event Passport; Athlete Card image | `lib/performance/`, `lib/passport/` |
| `/progression` | Progression | Saker Level, discipline levels, XP ledger, badges, how XP works | `lib/progression/` |
| `/assistant` | Assistant | AI chat that reads the person's data and proposes changes they approve | `lib/assistant/` |
| `/imports` | Import & export | Counts per import path, links to importers, full data download | `lib/imports/`, `lib/data-export/` |
| `/settings` | Settings | Account, public profile, preferences, privacy, connections, AI assistant, AI connections, data deletion | `lib/settings/`, `lib/connect-ai/settings-panel.ts` |

Performance is on unless `SAKER_PERFORMANCE_ENABLED=false`. Progression shows a neutral notice when
its database functions are missing.

### The Builder

The largest single feature of the site, in `builder/` (about 40 files) with `lib/plans/` and
`lib/templates/`.

- A canvas of weeks and sessions; session editors for strength, intervals and recovery.
- Premade templates, and a template library saved to the account.
- An exercise catalog matched to the app's catalog (`lib/exercises/approvedCatalog.ts`).
- Compile and review, then publish to the account (`sendToDevice.ts`, `POST /api/builder/publish`).
  The phone's planner then shows the program.
- Load a program back from the account to edit it (`loadFromDevice.ts`).
- An AI drawer that drafts a plan (`BuilderAssistantDrawer.tsx`, `aiPrompt.ts`).
- State in a Zustand store (`builder/store.ts`).

### The assistant

- Three providers the person can bring a key for (OpenAI, Anthropic, Gemini), plus the built-in
  Saker Pro option when `NEXT_PUBLIC_SAKER_PRO_ENABLED` is `true` (`lib/assistant/providers/`).
- A person's own key stays in their browser (`lib/assistant/key-store.ts`): local storage when they
  choose to remember it, otherwise session storage for the tab. It is never sent to Saker.
- The model's tool calls go to `POST /api/assistant/tools`, which calls the Saker API with the
  person's session. Tools can read and can preview a change. Applying a change is a separate action
  sent only by the approval card's Approve button.
- Saved chats are kept only in the person's browser, scoped to their account, and can be cleared
  from the Assistant page (`thread-store.ts`).

## Connect AI: the MCP server

`https://saker.fit/mcp` lets a person's own ChatGPT or Claude account read their Saker data and
propose changes. It is free.

| Path | What it is |
| --- | --- |
| `/mcp` | The MCP endpoint (Streamable HTTP) |
| `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server` | OAuth discovery |
| `/oauth/register`, `/oauth/authorize`, `/oauth/consent`, `/oauth/decision`, `/oauth/token`, `/oauth/revoke` | Saker as the authorization server ("Sign in with Saker") |
| `/connect-ai`, `/connect-ai/callback` | Stable address that forwards to Settings, where connections are managed, and the callback of the linking flow |
| `/connect-ai/review/[id]` | Review and approve a change an assistant proposed. Opens the app when installed |
| `/api/connect-ai`, `/api/connect-ai/app-review` | Approve, apply, revoke and clean-up actions; the app's review calls |
| `/.well-known/saker-delegation-jwks` | Public keys the Saker API uses to verify the website's delegated tokens |
| `/.well-known/saker` | Saker server discovery document |

Tools the server offers (server name `saker`, version 0.3.0):

- Reads: `get_my_profile`, `get_today_summary`, `get_training_context`, `get_training_plan`,
  `get_planned_workout`, `list_programs`, `list_routines`, `list_workouts`, `get_workout`,
  `list_health_activities`, `get_health_summary`, `get_recovery_summary`, `get_nutrition_summary`,
  `get_food_log`, `get_water_log`, `get_weight_history`, `get_fasting_history`,
  `find_plan_exercises`.
- Changes: `describe_change_commands`, `propose_changes` and `apply_changes`;
  `preview_training_plan_changes` and `apply_training_plan_changes`.

Every write returns a preview that the person must approve in Saker. Nothing changes until they do.

Source: `lib/mcp/`, `lib/connect-ai/`, `app/mcp/`, `app/oauth/`. Detail: `docs/CONNECT_AI.md`.

## Admin (`/ops`)

Open only to admin accounts with a live session. Every action, including looking at an account, is
written to the audit log first.

| Path | What it is for |
| --- | --- |
| `/ops` | Start page with counts and links |
| `/ops/accounts`, `/ops/accounts/[id]` | Find an account and see its state (never its content); support actions |
| `/ops/health` | Database, sign-in, Saker API and Redis checks; backups; deletions and admin changes needing attention |
| `/ops/audit` | The audit log |
| `/ops/reports`, `/ops/reports/[id]` | Moderation queue for reported posts, comments and accounts |
| `/ops/events`, `/ops/events/new`, `/ops/events/[id]` | Official event catalog and the deterministic badge generator |
| `/ops/instances` | Event instances |
| `/ops/share-tokens` | Event share tokens |
| `/ops/flagged-foods`, `/ops/flagged-foods/[barcode]` | Review of foods people flagged |
| `/ops/arena/events` | Arena official events |
| `/ops/design` | Internal tool for preparing screenshot assets |
| `/ops/forbidden` | Shown to a signed-in account without the admin role |

Source: `app/ops/`, `lib/admin/`, `lib/badges/`. Detail: `docs/OPS_RUNBOOK.md`.

## API routes

| Route | Does |
| --- | --- |
| `POST /api/builder/publish` | Publishes a compiled program to the account |
| `GET /api/builder/templates`, `/templates/[id]`, `/template-versions/[id]`; `POST /templates/edit` | Template library |
| `POST /api/builder/planned-workouts/[id]/start` | Starts a planned workout |
| `POST /api/assistant/tools` | Runs one assistant tool call or an approved apply |
| `/api/connect-ai`, `/api/connect-ai/app-review` | Connect AI actions |
| `POST /api/account/data-export` | Full data export (`saker-data-export`, format version 1) |
| `POST /api/athlete-profile/export` | Athlete profile export for use with an AI or a coach |
| `POST /api/performance/athlete-card` | Renders the Athlete Card PNG |
| `GET /api/profile-avatar` | Serves a profile avatar through a signed read |
| `POST /api/ops/events/[id]/generate-badge` | Generates and stores an event badge SVG (admin) |
| `POST /api/csp-report` | Receives Content Security Policy violation reports |
| `POST /api/diagnostics` | Receives browser error reports from the site's own pages |

Writes that change account data mostly run as server actions beside their pages
(`app/(platform)/actions.ts` and per-page action files), not as API routes.

## Files served for the mobile app

`public/.well-known/assetlinks.json` and `apple-app-site-association` let event and Connect AI
review links open the app. They must be served directly from `saker.fit` with no redirect. Their
current contents and what must change at store release are in
[Operations](OPERATIONS.md#app-link-files).
