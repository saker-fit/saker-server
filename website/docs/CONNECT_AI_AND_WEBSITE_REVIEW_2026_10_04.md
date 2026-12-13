# Connect AI and website review

Reviewed October 4, 2026, America/Phoenix.

This is the **baseline review** before the remediation changes. See
[the remediation record](SECURE_RELIABILITY_REMEDIATION_2026_10_04.md) for fixes,
current verification and remaining hosted rollout gates.

**Connect AI works for the demonstrated flow, but it and the wider website are not yet at the requested standard of dependable, secure, smooth operation.** The authorization design is strong and the current automated checks pass. This review nevertheless reproduced failures in proposal delivery, request isolation, Builder readback and plan saving. Production email ownership verification and several recovery and operational controls also need work.

Email/password login is an acceptable choice. Google sign-in is not required. Retain provider-managed authentication and strengthen verification, recovery, abuse protection and session handling. OAuth remains the protocol by which the AI assistant receives limited authorization; that does not require a social login provider.

No finite review can establish that software has no possible defects. The practical target is to close the confirmed defects, prove the required failure and isolation cases, and monitor the deployed service against explicit reliability targets.

## Scope and evidence

The review uses the **deployed source**, rather than treating the older local checkout as production.

| Evidence | Reviewed state |
| --- | --- |
| Website production | 552191dd4e7e1723e6758e92188192f57ff52487, confirmed through Vercel's production deployment for saker.fit |
| API source | a87ee15f05d30582782f33edda62eb0fac37b14f, identified by the deployment acceptance record; relevant authorization, semantic runtime and migrations inspected |
| API client contract | 37f32fda4b911427b44f35167206a62e173a84f7, vendored source and provenance checked |
| Live Supabase | Project yhjrpgjglzzwgzvffjmv: migration inventory, role/grant/RLS/function/storage metadata, advisors, and public Auth settings |
| Local checkout | HEAD 6dcea166df928a0f480964a73ddb7c80afed0f42; existing BuilderHeader edits were preserved; current production source was assembled separately for testing |
| Existing acceptance evidence | [Connect AI acceptance report][acceptance]: real one-owner SDK reads, notes preview, approval, apply, duplicate receipt, Calendar readback and revoked-token rejection |
| New production observations | Connect AI renders, an existing ChatGPT grant is displayed, public discovery is correct, health/readiness return 200, and anonymous MCP initialization returns 401 |

The review covered Connect AI UI/API/OAuth/MCP, the semantic API and database authorization boundary, email/password auth, reset/deletion/settings, Builder persistence/templates/imports, dashboard/calendar/activities/performance, Ops, public pages, accessibility, CSP, dependencies and release checks. Arena is a separate application; this review covers this repository's routing, shared-auth contract and headers, not a full audit of the Arena engine or all native mobile code.

The live checks were read-only. No connections were created/revoked, no production workouts were edited, and no flood, exploit or load test was performed against production. Reproductions used production functions with local fixtures or in-memory dependencies.

### Validation completed

| Check | Result and limit |
| --- | --- |
| Builder, Hevy, badges and security tests | **283 passed** against the production snapshot |
| Full MCP suite | **18 passed**, including actual local Redis, cryptographic checks and SDK HTTP flows |
| UI and authentication suite | **275 passed across 49 files** |
| Total distinct existing tests | **576 passed** |
| MCP TypeScript check | Passed |
| Production build and its TypeScript check | Passed with Next.js 16.3.6 |
| Exact deployed commit CI | MCP and website quality succeeded |
| Production browser | Desktop Connect AI loaded with no captured errors; 390px phone viewport showed readable content and no horizontal overflow |
| Public navigation | Blog header Features click stayed on the blog and did nothing; reproduced |
| Public styles | Homepage SSR gradient attributes existed, but computed background images were none; consistent with the deployed CSP conflict |
| API public checks | Warm health 200 in about 577ms and readiness 200 in about 329ms; single samples, not an uptime or latency benchmark |
| OAuth discovery | Correct resource/issuer/scopes and S256 advertised; public metadata does not prove per-client policy |
| Anonymous MCP | HTTP 401 with protected-resource challenge and no-store |
| Dependency audit | 22 high, 23 moderate and 6 low reported entries; exact inventory saved alongside this report |
| Existing hydration/browser suite | **Could not start on Windows:** fixture spawns next.cmd without a compatible launcher, producing spawn EINVAL before assertions |

The temporary installation used a lockfile import into pnpm. Its copied file dependency needed the generated API client copied into the installed package, and Sharp needed explicit temporary resolution because it is only a transitive dependency. These setup corrections did not alter production application source. The early local build regenerated the already-modified TypeScript cache; generated next-env changes were restored. The temporary Redis container was removed.

Passing tests establish their covered cases. They do not disprove the reproduced defects below. The hydration guard also only detects hydration-pattern messages, so it would miss other JavaScript/CSP failures. [Current CI][ci] runs MCP, unit/security, UI/auth, types and build, but not hydration or the complete production acceptance matrix.

## Controls that are already sound

Preserve these foundations while fixing the failures:

- Linking requires a validated first-party Saker account, a fixed callback, S256 PKCE, one-use owner-bound state, nonce and fresh external authentication. It does not match identities by email.
- External provider tokens and short-lived Saker delegation assertions have separate purposes and trust boundaries. Provider tokens are checked for signature, issuer, audience, lifetime and allowed client.
- Atomic Redis bindings retain immutable identity ownership and revoked subjects. A different Saker account cannot reclaim an identity by changing its email.
- Effective access is the intersection of provider scopes, saved user consent and the backend's live grant. Revocation is checked again; positive grants are not cached.
- Writes require a saved preview plus approval of that exact preview by its signed-in owner. The AI cannot manufacture the website approval.
- The database checks owner, connection, permissions, expiry, revisions and idempotent receipts. Preview simulates the shared executor and rolls back domain changes.
- The restricted semantic database login has no superuser, bypass-RLS, role/database creation, replication or memberships, and no direct public/auth/storage/private schema usage.
- All inspected public tables have RLS. All inspected SECURITY DEFINER functions have fixed search paths; none is callable by anon. Admin role membership is not user-writable.
- Responses have strict payload limits, private responses use no-store, tokens are not placed in client props, and upstream private error bodies are not surfaced.
- The website has substantial validation, exercise resolution, compile-review and import coverage. Hevy's transactional import and FIT hash deduplication are useful patterns to extend.

Evidence: [identity][identity], [store][store], [runtime][runtime], [first-party][firstparty], [MCP endpoint][endpoint], [backend delegation][backend-delegation], [backend semantic entry point][backend-semantic].

## Priority and implementation order

P1 means a release blocker for the requested reliability/security standard. P2 means a significant correctness, recovery or hardening gap. P3 means finishing and optimization. These are remediation priorities, not CVSS scores.

| Order | Finding | Priority | Responsible area |
| --- | --- | --- | --- |
| 1 | A3 and W1: edited physical rows and saved snapshots disagree | P1 | Website Builder and semantic API/database |
| 2 | W2: publishing/supersession can leave partial or inactive plans | P1 | Website persistence and database |
| 3 | A1: anonymous traffic can consume every user's MCP allowance | P1 | Website ingress/rate limiting |
| 4 | A2: normal multi-workout proposals lose their review URL | P1 | MCP output contract |
| 5 | A4: RIR/RPE edits do not round trip correctly | P1 | Official client, semantic writer and Builder |
| 6 | S1 and S2: verified email and correct session refresh forwarding | P1 | Authentication |
| 7 | S7: vulnerable XLSX parser on an actual upload path | P1 | Dependencies and migration UI |
| 8 | A5: sleeping API cannot provide a smooth first request | P1 for always-ready service | Hosting and UX |
| 9 | S5: production avatar bucket is absent | P1 for avatar feature | Storage/schema deployment |
| 10 | Remaining P2 findings and production acceptance matrix | P2 | Product, infrastructure and QA |

Do not hide failing states, increase mutation limits blindly, weaken token checks or remove database lock guarantees to make the happy path appear smoother.

## Connect AI findings

### A1 Anonymous requests can deny service to authenticated users

**P1, reproduced locally.** [endpoint.ts:209][endpoint-ingress] applies one shared ingress allowance before validating Authorization. [store.ts:106][store-rate] permits 600 requests per minute for this global key. After 600 anonymous calls in the local reproduction, a legitimate bearer request returned 429 without invoking authorization.

**Fix:** Add edge/per-source anonymous abuse control and separate authenticated account/client allowances. Keep a system capacity limit, but prevent untrusted requests from consuming the only allowance available to authenticated users. Apply equivalent isolation at the API proxy boundary.

**Acceptance:** Anonymous flood simulations cannot starve two legitimate accounts; invalid requests remain rejected, legitimate bursts behave predictably, and exhausted budgets return Retry-After without leaking identities. Run load cases in staging.

### A2 Ordinary proposals can be saved without delivering their review link

**P1, reproduced locally.** [tools.ts:398][tools-preview] saves a full backend preview and adds its review URL. The generic result encoder at [tools.ts:171][tools-result] duplicates the data in text and structuredContent, then applies a 48KiB cap.

A move request for three ordinary lifting workouts with six exercises and four sets each was approximately 513 bytes. Its preview was 34,845 bytes, but the encoded result was 73,428 bytes. One preview was saved; the SDK returned an error and **no review URL**. The suggested page/date-window remedy is irrelevant to this write.

**Fix:** Return a bounded proposal summary, preview ID, expiry and exact owner review URL. Keep complete before/after data on the Saker review page. Validate the response budget before stranding a proposal and give write-specific error guidance. Do not remove the safety cap.

**Acceptance:** Representative large workouts and the allowed action count either return a usable review URL or reject before saving with a useful explanation. Same-ID retries recover the same preview.

### A3 Approved AI changes can reload as the old workout in Builder

**P1, reproduced locally.** The [semantic migration writer][backend-write] updates physical name/notes/exercise/set data while preserving session_snapshot. [loadFromDevice.ts:232][load-snapshot] prioritizes that snapshot, including its display and execution protocol.

After a simulated approved change, physical rows contained a new name/cue and 12 reps at RPE 8. Builder loaded the old name/cue and 8 reps at RPE 7 from the snapshot. The earlier live Calendar notes test did not reload Builder and therefore did not establish this boundary.

**Fix:** Define one authoritative current aggregate. Semantic writes must atomically regenerate or invalidate affected editable plan/session snapshots and reconcile template detachment/provenance, or Builder must reconstruct current editable content from the authoritative rows while retaining provenance. Merely marking an old snapshot detached does not resolve its stale content. Preserve immutable snapshots for already-started sessions.

**Acceptance:** AI edit → approve → apply → Calendar, Builder reload and mobile readback all show the exact accepted change. A later Builder publish cannot resurrect the pre-edit workout. Cover template-derived and user-authored sessions, headers, notes, sets and exercise replacement.

### A4 RIR and RPE use incompatible edit contracts

**P1, reproduced across the deployed decoder and Builder renderer with simulated writer behavior.** The official [PlanSet contract][planner-contract] and [MCP set input][plan-input] expose target_rpe but not target_rir. Builder supports both. The [semantic writer][backend-effort] updates RPE without clearing an existing RIR.

A set already targeting RIR 2 could be reviewed as RPE 8, then retain both values; Builder prioritizes RIR 2 and shows the old effort target.

**Fix:** Extend the authoritative upstream DTO/read/preview/write contract to preserve RIR, enforce the intended mutual exclusion, support explicit clearing and display the exact effort in review. Until supported, reject unsupported effort edits rather than promising their effect. Likewise state the limits of structured cardio and other unsupported Builder edits.

**Acceptance:** RIR → RPE, RPE → RIR, clearing effort and unchanged round trips produce identical approved/reloaded values. Unsupported fields cannot disappear unnoticed during full exercise replacement.

### A5 The free sleeping API contradicts always-ready connection behavior

**P1 for the requested always-smooth experience; documented deployment limitation.** The [acceptance record][acceptance] documents free Render hosting and cold-start retry. Website upstream deadlines are five seconds and the MCP total deadline is fifteen seconds. Render documents idle sleep after fifteen minutes and roughly a minute to wake. [Render free hosting](https://render.com/docs/free).

**Fix:** Move the semantic API to appropriately sized always-on hosting when approved, then measure it. If free hosting is retained, explicitly present a waking/unavailable state and safe user retry; do not claim always-ready operation. Keep stable mutation identifiers during ambiguous outcomes.

**Acceptance:** First use after prolonged idle meets an agreed latency target. Connection-list, linking, reads, preview, approval and apply recover from timeouts without duplicate writes. This review purchased no hosting.

### A6 Provider key outages are reported as bad credentials

**P2, reproduced locally.** [identity.ts:25][identity-verify] catches every verification/key-fetch failure and returns 401. A key resolver throwing a network error for an otherwise valid signed token was classified as unauthorized. This can force unnecessary reconnect attempts during a provider outage or rotation.

**Fix:** Distinguish cryptographic/claim failures from key-provider network/timeout failures. Both must deny access; transient dependency failures should produce a retryable 503, not invalid_token.

**Acceptance:** Bad signatures/expired or foreign tokens return 401; provider outage returns a safe 503; restored service/key rotation works without rebinding identities.

### A7 Parallel link attempts interfere with one another

**P2, source-confirmed.** All flows share one [link-state cookie][link-cookie]. A new attempt overwrites the earlier state, and [callback.ts:69][callback-clear] deletes it even when an older callback mismatches the current flow. Two tabs can consequently invalidate both legitimate attempts.

**Fix:** Support explicitly scoped parallel flows or deliberately prevent a second flow with clear start-over behavior. A stale/mismatched callback must not erase a newer valid attempt.

**Acceptance:** Two tabs, different clients, back navigation, expired callbacks and repeated connect clicks preserve the active flow and still reject replay/CSRF.

### A8 Onboarding should distinguish linking from a verified assistant

**P2, product improvement and acceptance gap.** The page's Connected badge is based on the stored grant, not proof that ChatGPT discovery and tools currently work. The current instructions require manual advanced OAuth configuration and the same external connection identity; Saker and Auth0 use separate identity systems.

**Fix:** Present clear progress: Saker signed in → AI identity linked → assistant configured → safe read verified. Explain the separate password identity in ordinary language, provide copy controls/examples and actionable workspace/expired-login guidance, and avoid showing a second generic Connect action when already linked without explaining reconnection. GET currently lists backend-active records even when their Redis binding is absent; show a repair state for this case. Improve client registration compatibility where the authorization provider supports it.

The deployment record states one-hour access tokens and no refresh grant for the ChatGPT client. **Do not weaken token expiry.** Independently test the client after expiry and decide whether secure rotating refresh tokens or a clear reauthorization flow is needed. Public OIDC metadata does not establish actual per-client refresh policy.

**Acceptance:** A fresh user connects using email/password from desktop and phone without support intervention; wrong identity, email already bound, read-only/write selection, disconnect/reconnect, permission change, one-hour expiry and workspace restrictions all have correct outcomes. Verify the provider's actual settings. [Official ChatGPT setup](https://developers.openai.com/plugins/deploy/connect-chatgpt), [authentication guidance](https://developers.openai.com/plugins/build/auth).

### A9 Privacy, retention and deletion must cover the new stores

**P2, confirmed disclosure and lifecycle gaps.** [PrivacyPolicy.tsx:5][privacy] remains dated March 11 and does not explain Connect AI/assistant transfers or the new Auth0/Redis stores. The [consent UI][connect-ui] lists categories but lacks an onward-copy explanation or policy link. Disconnect blocks future access; it cannot erase content already delivered to an assistant.

Redis deliberately retains identity tombstones and approval records; only link states and full Redis previews expire. [Account deletion][deletion] handles Supabase storage/database/auth, with no corresponding Auth0/Redis orchestration shown. It must not claim all cloud records are gone without defining retained security records.

**Fix:** Inventory data across every store, document recipients/categories/retention and external assistant terms, and add deletion/reconciliation for discretionary records. Retain only the justified immutable security identifiers needed to prevent reassignment, with truthful disclosure. Do not delete identity ownership casually. Schedule SQL preview cleanup as described under B2.

**Acceptance:** Disconnect and account deletion immediately prevent reads/writes, discretionary records are cleaned, retained security records follow the stated policy, and existing assistant copies are explained before consent. This is a transparency/engineering finding, not a legal compliance opinion.

### A10 Reliability cannot be managed with a disabled metric sink

**P2, source-confirmed.** [runtime.ts:52][runtime-metric] installs a no-op metric callback although tools already construct outcome/latency/request-ID events. Record privacy-safe operation results, dependency failures, rate limits, preview sizes, retries and latency; alert on failures. Never log tokens, identity claims, arguments or health payloads.

Also test Redis outages/restore, signing and encryption-key rotation, deleted accounts, provider key rotation, response limits and ambiguous disconnect outcomes. Identity tombstones and approval receipts need a tested recovery strategy; backup existence alone does not prove restoration.

**Acceptance:** A staging failure produces a useful alert/correlation ID without private data. Restored stores preserve non-reassignable bindings and cannot resurrect revoked access or lost approval state.

### A11 The assistant lacks some coaching context and edit capabilities

**P2 capability/UX gap.** get_my_profile returns account/instance/permissions rather than goals, injuries, equipment or training preferences. The editable semantic plan contract is narrower than the complete Builder representation, particularly structured cardio steps and template metadata.

**Fix:** State supported operations precisely, instruct the assistant to ask for missing constraints, and add broader context only through a reviewed allowlisted contract. Do not present a successful profile read as complete training context.

**Acceptance:** Missing context is identified before a plan proposal; unsupported edits are rejected or explained; supported edits preserve untouched fields and provenance.

## Authentication and website security findings

### S1 Production signup does not verify email ownership

**P1 for the requested account-security standard; live-confirmed.** Public Supabase Auth settings report mailer_autoconfirm=true with email signup enabled. [login/actions.ts:85][signup] points confirmations to a target page, and no general SSR confirmation handler exists.

**Fix:** Implement a safe token-hash confirmation handler and expired/used-link recovery, then enable email verification in hosted settings. Define re-verification for existing automatically confirmed accounts; do not treat their confirmation timestamp alone as evidence of email ownership. Protect both Saker and the separate AI password identity against abuse.

**Acceptance:** New unverified accounts cannot authorize sensitive account operations; email confirmation works across devices and returns safely to Connect AI. Email, password and recovery remain the supported login method; Google is unnecessary.

### S2 Refreshed cookies are not forwarded correctly to server rendering

**P1 reliability, reproduced.** [proxy.ts:42][proxy] clones headers before refresh. [supabase/server.ts:35][session-server] retains the clone, updates request cookies and rebuilds the response with the old forwarded headers. A local NextRequest reproduction showed the request cookie refreshed while the forwarded cookie remained stale.

**Fix:** Copy the mutated Cookie header into the forwarded headers, retaining nonce/current-path/rewrite headers and response cookies.

**Acceptance:** An expired access token refreshes once and the same request's Server Components/dashboard see the refreshed session. Include multi-tab and intermittent network cases.

### S3 Password recovery hides failures and uses a weaker policy

**P2, source-confirmed.** [reset-password-view.tsx:316][reset] ignores the returned resetPasswordForEmail error, so rate limiting or delivery/configuration errors can show success. Signup requires eight characters; recovery permits six.

**Fix:** Share one password policy with hosted settings, allow long password-manager passphrases, check operational reset errors while avoiding account enumeration, and verify breached-password/abuse protection where available. Canonicalize reset/confirmation hosts: public requests use saker.fit and Settings uses app.saker.fit, while cookies are host-only. Replace support-email-only expired-link recovery with self-service resend.

**Acceptance:** Delivery and 429 errors have safe retry guidance; valid, expired, replayed and cross-device links work; redirect allowlists are exact; policy is consistent; old-session behavior after password change is verified. Hosted SMTP/password minimum/session protections and Auth0 password policy remain configuration checks. [Supabase password security](https://supabase.com/docs/guides/auth/password-security).

### S4 Some cookie-authenticated mutation APIs lack explicit origin checks

**P2, confirmed protection gap; no takeover demonstrated.** [Builder publish][publish-route], [template edit][template-route], [start workout][start-route] and [badge generation][badge-route] lack the explicit same-origin enforcement already used by Connect AI/export. Some accept bodyless or invalid/default requests. SameSite=Lax is not equivalent to same-origin protection from an untrusted sibling domain.

**Fix:** Reuse a strict origin/fetch-metadata gate; enforce method, body type/size and schema before mutation, and return safe consistent errors. Next Server Actions already have framework origin protections; review API handlers separately.

**Acceptance:** Foreign/sibling origins cannot mutate any account or admin resource. Same-origin authenticated calls work and unauthenticated/foreign-ID requests disclose no extra information.

### S5 Avatar storage exists in code but not production

**P1 functionality, live-confirmed.** The live bucket catalog has no profile-avatars bucket or its policies. [Settings upload][avatar] targets it, so upload cannot work as implemented.

**Fix:** Reconcile this website requirement with the authoritative deployment migration graph and provision the correct bucket/ownership/size/type policies. Do not replay old website migrations blindly over the newer consolidated backend schema.

**Acceptance:** Upload, replacement and removal work; another account cannot modify the object; failed database writes clean up appropriately; disallowed size/types fail safely.

### S6 Permanent deletion needs stronger proof and complete recovery

**P2 hardening.** [delete-account/actions.ts:104][delete-action] relies on the existing session and typed confirmation. Add recent password/OTP proof for irreversible deletion, define account-write barriers and use durable retryable cleanup where request duration is insufficient.

**Acceptance:** Interrupted storage/database/auth cleanup resumes correctly, concurrent uploads/writes cannot recreate data, AI access denies immediately, and cross-store deletion/retention matches A9. Test existing access and refresh credentials after deletion/password change; do not assume local sign-out alone establishes global revocation.

### S7 The dependency lock contains security and installation debt

**P1 for reachable XLSX parsing; P2 for remaining triage.** The audit reported **51 entries: 22 high, 23 moderate, 6 low, zero critical**. These are not 51 demonstrated website exploits. See [the exact inventory](CONNECT_AI_REVIEW_DEPENDENCIES_2026_10_04.json).

- **xlsx 0.18.5 is reachable:** [MigratePage.tsx:198][migrate] parses user-selected workbooks on the main thread. Known prototype-pollution and ReDoS advisories affect reading crafted files. Disable or replace this path with a maintained patched distribution/parser; use a worker and expanded-data limits. The npm xlsx package does not supply the maintained patched releases through a normal audit fix. [Prototype pollution](https://github.com/advisories/GHSA-4r6h-8v6p-xvw6), [ReDoS](https://github.com/advisories/GHSA-5pgg-2g8v-p4x9), [maintainer installation guidance](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/).
- **react-router-dom is apparently unused:** this Next.js repository contains no application imports. Remove its dependency chain rather than attributing its SSR/router advisories to reachable Next handlers.
- **Supabase's ws chain and build/test packages need triage:** update supported parents/locked transitive packages, confirm actual server/client reachability and retest. Separate dev-server/build risks from production request risks.
- **Sharp is undeclared:** [athlete-card-png.ts:3][sharp] imports it directly, but installation relies on Next's optional transitive package. Declare and lock it as a direct dependency.
- **CI currently has no dependency-audit gate:** add a policy for reachable production high-severity findings and tracked exceptions rather than simply counting every advisory propagation as a blocker.

**Acceptance:** Clean installation/build/exports pass with declared dependencies, XLSX parsing no longer uses an affected version, and high-severity reachable paths are fixed or explicitly assessed with evidence.

## Wider website correctness and usability

| ID and priority | Evidence and consequence | Required fix and acceptance |
| --- | --- | --- |
| W1 P1 Stale edits in Builder | [store.ts:783][builder-store] clears a snapshot only for template-backed sessions. [sendToDevice.ts:400][send-snapshot] reuses it; [materialization.ts:107][materialize] can return unchanged. Reproduced: edited 45-minute run saved its original 30-minute protocol. | Invalidate/rebuild every edited current snapshot and hash the full persisted payload. Load → edit each field → save → reload preserves changes for both template and user-authored sessions; started-session history stays immutable. |
| W2 P1 Nonatomic publication | [sendToDevice.ts:955][send-publish] deactivates the old program before inserting its replacement. Child writes and supersession are separate. Reproduced insertion failure left the old plan inactive. | Transactional validated publish/supersession with idempotency, version checks and per-user concurrency. Failure at every stage leaves the old plan intact; retries and parallel tabs do not duplicate or overwrite newer work. |
| W3 P1/P2 Large accounts silently truncate | [config.toml:18][row-config] sets max_rows=1000 locally; [activity loader][activities-load], [device loader][load-rows], [calendar loader][calendar-load] and profile export use large limits without paging. Hosted ceiling remains to verify. | Stable pagination/chunking and server aggregates, plus explicit completeness state. Test over 1,000 activities, exercises, sets and steps against the actual hosted ceiling. |
| W4 P2 Fabricated dashboard fallback | [dashboard-data.ts:1105][dashboard] substitutes [mock mileage/PR/compliance data][mock] on rejection; not identified as demonstration values in authenticated widgets. | Remove production mock fallbacks; show loaded/empty/error/stale states and retry. Network/DB failure never fabricates activity or progress. |
| W5 P2 Calendar hides load failures | [calendar-data.ts:696][calendar-errors] treats DB errors as no active plan/empty rows; outer source-status checks miss them. | Preserve per-source error/completeness status and show partial-data warnings/retry. Returned Supabase errors and rejected promises both produce accurate UI states; add platform error boundaries. |
| W6 P2 Nutrition replacement is incomplete | [sendToDevice.ts:691][nutrition] leaves old targets when new input is empty, only upserts supplied days and ignores some update errors. Server execution can use server timezone. | Define replace/preserve semantics, reconcile removed days, validate all writes, use account timezone and include nutrition in atomic publish. Shortened/disabled plans do not resurrect old goals. |
| W7 P2 File parsing can mislabel data | [MigratePage.tsx:204][migrate-index] attaches async results by changing array index. Adding/removing files before completion can put A's data on B's filename. | Immutable file IDs, cancellation/error handling, worker parsing and aggregate/expanded-size/row limits. Overlapping selections and out-of-order results always affect the right file. |
| W8 P2 Template writes and UX are unsafe | [template route:89][template-create] performs separate definition/version/pointer/preference writes; max+1 versioning races. [BuilderSidebar.tsx:93][sidebar-save] closes the editor after logging a failed save. | Transactional version creation; validate source-version-definition association; derive origin server-side; keep entered values/error visible. Failure leaves no orphan rows and concurrent saves are deterministic. |
| W9 P2 Draft and account transitions lose protection | [BuilderPage.tsx:187][dirty] resets the clean baseline on mount and only guards beforeunload. [store.ts:380][local-storage] uses unguarded browser-global routines/overrides. Template library fetch ignores account transitions. | Account-scoped recoverable drafts/dirty state, client-route departure handling, safe storage failures, auth-dependent library refresh/cancellation. Switching accounts cannot show another account's local routines. |
| W10 P2 Metrics disagree with account/plan state | [dashboard-data.ts:1079][week] uses UTC week boundaries, compliance includes inactive replaced plans, and presentation hardcodes miles/lb. [progression widget][progression] includes fixed decorative rising bars. | One timezone/unit/active-plan policy and real trend/PR data, or honestly label unavailable/decorative content. Dashboard/calendar/activity/performance agree at midnight, DST and midweek replacement. |
| W11 P2 Keyboard and screen-reader gaps | [BuilderPage sensors][sensors] provide pointer-only drag workflows; [ConfirmDialog][dialog] lacks focus/Escape management; [toasts][toasts] lack live announcements; mobile nav has no accessible name/state. | Accessible dialogs, focus restoration/trapping, keyboard plus Add/Move controls, labels and announcements. Keyboard/screen reader can complete plan creation/edit/publish, imports and confirmations. |
| W12 P2 CSP blocks intended visual styles | [policy.mjs:180][csp] permits nonce styles but only Builder gets style attributes. Homepage's SSR backgrounds were present as attributes but computed none in the production browser. Dashboard/performance/blog also contain SSR style attributes. | Move static styles to CSS and use a CSP-compatible chart strategy or narrowly permit necessary attributes without loosening script policy. Check initial SSR and later client updates in production; direct style-property assignments have different behavior. [MDN CSP behavior](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/style-src-attr). |
| W13 P2/P3 Public navigation and performance | [Header][header] scrolls the current document; Features did nothing on the live blog. [root layout][layout] forces static public routes dynamic. Blog lacks article-specific metadata/canonicals; no sitemap/robots route found; a large logo and eager screenshots add download cost. | Real homepage fragment links, route-specific metadata/sitemap policy, appropriate rendering/cache boundaries and resized responsive/lazy assets. Measure mobile Core Web Vitals and verify links from every public route. |
| W14 P2 Ops audit and pagination | [mutate.ts:46][admin-audit] tolerates missing audit writes despite promising recorded mutations. Ops lists cap older records without navigation. | Atomic audit or durable outbox with alerts; visible pagination/limits. Every privileged mutation has a durable attributable record and older records remain reachable. |
| W15 P2 Unsupported import paths remain reachable | Strong/MacroFactor cards say Coming Soon, but format detection can execute them. Strong's partial insert can be skipped on retry; MacroFactor lacks deduplication. | Gate unfinished paths or implement transactional/idempotent import and preview. Interrupted and repeated imports create no duplicates or partial histories. |

### The separate prompt and athlete export flow

This is distinct from the MCP connection. [aiPrompt.ts][ai-prompt] can choose a duration-only exercise for a reps/weight example and interpolate unescaped exercise labels into example JSON; one-item/quoted-label examples reproduced invalid or contradictory output. Generate examples with JSON serialization and real metric-compatible catalog entries. Catch clipboard denial in the legacy SessionEditor UI.

[athleteProfileExport/service.ts][athlete-export] catches individual section failures and still returns an apparently normal downloadable profile. Add clear per-section completeness and UI warnings, paginate beyond API row ceilings, and use explicit workout dates/account timezone rather than only logged_at for the training window. Test backfilled workouts, local midnight, sparse/large histories and failed sections. Preserve its authenticated-subject binding, strict export allowlist and no-store protections.

## Backend database and operational follow-up

These findings require coordinated backend changes and configuration checks.

| ID | Finding | Fix and acceptance |
| --- | --- | --- |
| B1 P2 Proxy rate-limit identity | [connect.ts:45][backend-rate] uses the limiter's default IP key; [render.yaml][render-config] conservatively sets trusted proxy CIDRs to none. Shared Render/Vercel egress may collapse users into one bucket. Actual production collision was not tested. | Keep conservative proxy trust; use authenticated account/connection budgets and separately designed ingress limits. Test two accounts through the real staging proxy. |
| B2 P2 SQL preview retention | [retention migration:42][backend-retention] purges expired unapplied previews only when that owner creates another preview. Live metadata showed an expired unapplied row and no matching scheduled purge. | Bounded scheduled purge of expired unapplied payloads; preserve compact durable applied receipts and tombstones. Test concurrent purge/apply and inactive-account retention. Redis preview TTL is separate and already bounded. |
| B3 P2 Global write contention | [planner lock function][backend-locks] uses table-wide barriers for preview/apply and other writes. Plain semantic reads do not acquire them. | Measure mixed multi-account preview/apply/import/sync latency and lock waits. Preserve accepted atomicity/deadlock guarantees when designing narrower locking. |
| B4 P2 Incomplete readiness | [app.ts:125][backend-ready] checks only the sync store, while Render health uses constant liveness. Delegated pool/role checks happen at startup. | Bounded readiness/monitoring for the semantic dependency; simulated pooler/role/TLS failures must become visible without disclosing private data. |
| B5 P2 Timeout budget mismatch | [connect-runtime.ts:44][backend-pool] has a five-connection pool and 10-second SQL/12-second query budget, while website upstream requests time out at five seconds. | Align deadlines/cancellation where safe, or make pending/ambiguous outcomes explicit. Retry exact request/preview IDs and verify one committed result under disconnects/exhaustion. |
| B6 P2 Recovery and rotation | Redis identity ownership, approvals, connection tombstones and SQL receipts are security-critical recovery state. Current acceptance still lacks restore/rotation proof. | Restore drills, encrypted backup/retention policy, key-rotation procedure, revocation-preservation checks and a recovery runbook. Include Supabase Storage separately. |

### Live advisor triage

**Re-run on 2026-11-15**, after the backend's wave-2 migrations (last migration
`20261115100500`). Security: 81 informational RLS-without-policy findings
(private, backend-only tables), 0 mutable search-path warnings, two public
extensions, 153 authenticated-callable SECURITY DEFINER warnings, and
leaked-password protection reported **off**. Performance: 0 auth/RLS
initialization-plan warnings, 6 overlapping permissive-policy findings, no
duplicate indexes, 31 unindexed foreign keys and 163 unused-index notices. The
same caution applies: these are not vulnerability counts. The October 4 figures
below are kept as they were found.

The live security advisor reported 14 informational RLS-without-policy findings, 44 mutable search-path warnings, two public extensions and 131 authenticated-callable SECURITY DEFINER warnings. **These counts are not confirmed vulnerability counts.** Backend-only private tables can correctly have no client policies; the warned mutable-path functions were invokers; protected application RPCs deliberately use SECURITY DEFINER. Do not widen privileges to silence the advisor.

The performance advisor reported 158 auth/RLS initialization-plan warnings, six overlapping permissive-policy findings, three duplicate-index findings, 63 unindexed foreign keys, 92 unused-index notices and fixed Auth allocation of ten connections. Prioritize actual workload plans and deletion/write paths, replace eligible row-by-row auth calls with initialization subqueries, consolidate overlapping policies carefully and remove genuinely duplicate indexes. Do not delete unused indexes solely because a short observation window showed no use.

Remediation references: [RLS performance](https://supabase.com/docs/guides/database/database-linter?lint=0003_auth_rls_initplan), [overlapping policies](https://supabase.com/docs/guides/database/database-linter?lint=0006_multiple_permissive_policies), [duplicate indexes](https://supabase.com/docs/guides/database/database-linter?lint=0009_duplicate_index), [foreign-key indexes](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys), [definer review](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable), [search paths](https://supabase.com/docs/guides/database/database-linter?lint=0011_function_search_path_mutable), [public extensions](https://supabase.com/docs/guides/database/database-linter?lint=0014_extension_in_public), [tables without policies](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy).

## Completion plan and release gates

First fix the shared persistence/snapshot/effort contracts and atomic publishing. These affect both ordinary Builder use and AI edits. Address anonymous starvation, proposal output and authentication/session/parser blockers in parallel. Reconcile missing storage and deploy through the authoritative backend migration history.

Next finish recovery/onboarding/error states, dependency updates, telemetry, retention/backup procedures and always-on capacity. Then run the full matrix against the exact release candidate using dedicated staging accounts. Production write acceptance must use explicitly authorized disposable fixtures or specific approved changes.

| Gate | Evidence required before marking complete |
| --- | --- |
| New-user email/password connection | Verified ownership; strong consistent passwords; signup/reset/resend work across devices; no Google requirement |
| Real ChatGPT behavior | Every read tool, pagination, empty/sparse/large data, missing IDs and safe useful errors; exact current deployment recorded |
| Account and client isolation | Two real accounts, two clients, read-only grant, cross-owner IDs/preview/approval attempts and deleted accounts all denied appropriately |
| Approved write semantics | Apply before approval denied; exact approved changes only; expiry/stale revision conflicts; retry same ID commits once |
| Complete data round trip | Names/notes/dates/durations/exercises/sets/RIR/RPE/cardio/template provenance agree across API, review, Calendar, Builder reload and supported mobile sync |
| Large proposal delivery | Typical large and maximum supported proposals yield usable review links, with bounded responses and no hidden partial data |
| Atomic ordinary Builder writes | Failure injection at every program/session/child/nutrition/supersession stage preserves the prior plan; concurrent tabs conflict safely |
| Abuse isolation | Anonymous and one abusive client cannot starve unrelated accounts; edge/proxy/account budgets and Retry-After verified |
| Session and token lifecycle | First-party refresh forwarding, provider access-token expiry, secure reauth/refresh, provider key outages/rotation and reconnect proven |
| Disconnect and deletion | Immediate denial using old credentials; ambiguous cleanup recovers; discretionary data deletion and justified retention match policy |
| Availability and load | Idle first request, realistic concurrent users, connection exhaustion, slow SQL, proxy limits and global locks meet explicit budgets |
| Recovery | Redis/SQL/Storage restore drill; revocation and non-reassignable identity bindings survive; signing/encryption rotation works |
| Website quality | No fabricated metrics, complete pagination, accurate timezone/units/errors, keyboard/screen-reader flows and CSP-compatible rendering |
| Release automation | Current protected CI plus portable desktop/mobile browser checks, negative/failure integration cases and audited dependencies |

Proposed reliability targets, to agree and measure rather than claim today: at least 99.9% service availability; warm read p95 under two seconds; bounded preview/apply latency within the published request deadline; a usable first request after idle; zero duplicate applies or partial publishes; zero cross-account/client access in the negative matrix. Track observed rates and alert thresholds. Safety and complete data take precedence over shortening an already bounded deadline.

The owner-reported ChatGPT connection and prior one-account SDK notes test are useful existing evidence. They do not complete the multi-owner/client/read-only, expiry/rotation, compound edits, Builder/mobile readback, load and recovery gates. No fresh AI chat execution, production multi-account writes, hosted Auth0 management policy inspection or restore drill was performed in this review.

### Definition of ready

Mark the product ready for broad dependable use when the P1 findings are fixed, P2 security/data-integrity work is resolved or explicitly accepted with evidence, the required matrix passes on the deployed release, and operational monitoring/recovery is in place. Retain email/password login. The desired improvement is a connection users can understand, authorize, verify and recover without compromising the existing strong authorization boundary.

[acceptance]: `docs/CONNECT_AI_ACCEPTANCE.md#L1`
[ci]: `.github/workflows/mcp-quality.yml#L1`
[identity]: `lib/connect-ai/identity.ts#L1`
[store]: `lib/connect-ai/store.ts#L1`
[runtime]: `lib/connect-ai/runtime.ts#L1`
[firstparty]: `lib/connect-ai/first-party.ts#L1`
[endpoint]: `lib/mcp/endpoint.ts#L1`
[backend-delegation]: https://github.com/saker-fit/saker-server/blob/main/server/saker-api/src/delegation.ts#L1
[backend-semantic]: https://github.com/saker-fit/saker-server/blob/main/server/saker-api/src/semantic.ts#L1
[endpoint-ingress]: `lib/mcp/endpoint.ts#L209`
[store-rate]: `lib/connect-ai/store.ts#L106`
[tools-preview]: `lib/mcp/tools.ts#L398`
[tools-result]: `lib/mcp/tools.ts#L171`
[backend-write]: https://github.com/saker-fit/saker-server/blob/main/supabase/migrations/20260928003345_connect_ai_planner.sql#L193
[load-snapshot]: `builder/loadFromDevice.ts#L232`
[planner-contract]: `vendor/api-client/client/src/planner.ts#L20`
[plan-input]: `lib/mcp/plan-inputs.ts#L7`
[backend-effort]: https://github.com/saker-fit/saker-server/blob/main/supabase/migrations/20260928003345_connect_ai_planner.sql#L250
[identity-verify]: `lib/connect-ai/identity.ts#L25`
[link-cookie]: `app/api/connect-ai/route.ts#L125`
[callback-clear]: `app/connect-ai/callback/route.ts#L69`
[connect-ui]: `app/connect-ai/connect-ai.tsx#L184`
[privacy]: `site-pages/PrivacyPolicy.tsx#L5`
[deletion]: `lib/account-deletion/delete-account.ts#L395`
[runtime-metric]: `lib/connect-ai/runtime.ts#L52`
[signup]: `app/login/actions.ts#L85`
[proxy]: `proxy.ts#L42`
[session-server]: `lib/supabase/server.ts#L35`
[reset]: `app/auth/reset-password/reset-password-view.tsx#L316`
[publish-route]: `app/api/builder/publish/route.ts#L8`
[template-route]: `app/api/builder/templates/edit/route.ts#L40`
[start-route]: `app/api/builder/planned-workouts/%5Bid%5D/start/route.ts#L7`
[badge-route]: `app/api/ops/events/%5Bid%5D/generate-badge/route.ts#L185`
[avatar]: `app/(platform`)/settings/actions.ts#L562
[delete-action]: `app/delete-account/actions.ts#L104`
[migrate]: `site-pages/MigratePage.tsx#L198`
[sharp]: `lib/performance/athlete-card-png.ts#L3`
[builder-store]: `builder/store.ts#L783`
[send-snapshot]: `builder/sendToDevice.ts#L400`
[materialize]: `lib/templates/materialization.ts#L107`
[send-publish]: `builder/sendToDevice.ts#L955`
[row-config]: `supabase/config.toml#L18`
[activities-load]: `lib/activities/completedActivities.ts#L536`
[load-rows]: `builder/loadFromDevice.ts#L154`
[calendar-load]: `lib/app-calendar/calendar-data.ts#L730`
[dashboard]: `lib/app-hub/dashboard-data.ts#L1105`
[mock]: `lib/app-hub/mock-data.ts#L72`
[calendar-errors]: `lib/app-calendar/calendar-data.ts#L696`
[nutrition]: `builder/sendToDevice.ts#L691`
[migrate-index]: `site-pages/MigratePage.tsx#L204`
[template-create]: `app/api/builder/templates/edit/route.ts#L89`
[sidebar-save]: `builder/BuilderSidebar.tsx#L93`
[dirty]: `builder/BuilderPage.tsx#L187`
[local-storage]: `builder/store.ts#L380`
[week]: `lib/app-hub/dashboard-data.ts#L1079`
[progression]: `app/(platform`)/_components/progression-snapshot.tsx#L28
[sensors]: `builder/BuilderPage.tsx#L129`
[dialog]: `components/ui/ConfirmDialog.tsx#L32`
[toasts]: `components/ui/ToastStack.tsx#L25`
[csp]: `lib/security/policy.mjs#L180`
[header]: `components/Header.tsx#L12`
[layout]: `app/layout.tsx#L35`
[admin-audit]: `lib/admin/mutate.ts#L46`
[ai-prompt]: `builder/aiPrompt.ts#L69`
[athlete-export]: `lib/athleteProfileExport/service.ts#L230`
[backend-rate]: https://github.com/saker-fit/saker-server/blob/main/server/saker-api/src/connect.ts#L45
[render-config]: `render.yaml#L32`
[backend-retention]: https://github.com/saker-fit/saker-server/blob/main/supabase/migrations/20260928012658_connect_ai_preview_retention.sql#L42
[backend-locks]: https://github.com/saker-fit/saker-server/blob/main/supabase/migrations/20260921023100_planner_recovery_compound_sync.sql#L858
[backend-ready]: https://github.com/saker-fit/saker-server/blob/main/server/saker-api/src/app.ts#L125
[backend-pool]: https://github.com/saker-fit/saker-server/blob/main/server/saker-api/src/connect-runtime.ts#L44
