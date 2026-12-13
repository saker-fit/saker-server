# Secure reliability remediation — October 4, 2026

Status: implementation candidate verified locally on October 5, 2026;
production has not been changed by this remediation. The baseline audit is
[Connect AI and website review](CONNECT_AI_AND_WEBSITE_REVIEW_2026_10_04.md).
Historical acceptance records describe their original release, not this candidate.

Local website gates currently pass: 290 core/import/security tests, 407 auth/UI
tests, 30 MCP tests, 14 production desktop/mobile browser checks, strict website
and MCP TypeScript checks, and a full npm audit with zero advisories. Backend
real-stack results and final release candidates are recorded separately below.

The owner chose free API hosting with cold-start retries. A request after idle can
still take about a minute to become available. No paid upgrade, keepalive service,
relaxed authorization or unlimited upstream deadline is included. Email/password
login remains the account method; Google sign-in is not required.

## Implemented fixes and their boundaries

| Audit findings | Candidate changes | Verification and deployment boundary |
| --- | --- | --- |
| A1 | Trusted Vercel source identity; independent anonymous, verified owner/client and authenticated capacity budgets; verified account budget before grant lookup | Disposable Redis/cryptographic MCP regression. Hosted edge abuse settings still need inspection. |
| A2 | Bounded proposal summary always delivers preview ID, expiry and full owner review link, including compound 20-action previews | Normal multi-workout and maximum preview delivery tests. |
| A3, A4, W1 | Official client adds RIR; exclusive RPE/RIR writer; editable snapshots and materialized plan definitions refreshed; every local edit invalidates stale snapshots; started history immutable | Real Postgres effort/clear/legacy request matrices plus compiler/readback harness. Requires coordinated client/API/SQL release. |
| A5–A8 | Dependency failures return retryable 503; Retry-After retained; independent link-flow cookies; linked/read-verified/repair states; concrete assistant setup and renewal instructions | Local HTTP, identity, flow and UI tests. Free idle delay remains accepted. Actual assistant expiry/renewal is a hosted acceptance gate. |
| A9, S6 | Fresh password plus typed DELETE and acknowledgement; exact durable deletion manifest; owner-checked Redis retirement/content cleanup; resumable failed deletion; RLS/Storage/write/RPC fences | Real database and Redis owner/ACL/failure/pagination/large-index tests. No production accounts deleted for QA. Minimal immutable binding and audit tombstones remain; independent Auth0/assistant/browser copies are explained. |
| A10 | Allowlisted MCP events plus private website diagnostics with generated references and fixed machine classes; raw provider exceptions, account/query/file identifiers and health values are removed from logs and loader throws | Hostile-payload privacy tests and full core/UI regressions pass. Hosted alerts and restore/rotation drills still need completion. |
| A11 | Explicit profile-context questions, RIR/effort review, truthful capability limits | Prompt/UI/schema tests. Unsupported structured endurance rewrites stay unavailable. |
| S1–S3 | General SSR email confirmation, resend recovery, pinned first-party redirects, shared 12-character password minimum; refreshed cookies forwarded with preserved CSP/rewrite headers; owner-bound expiring recovery state and global sign-out retry | Auth/server/UI tests. Supabase settings/templates require the rollout below. Auto-confirmed historical accounts do not prove email ownership. |
| S4 | Exact same-origin/Sec-Fetch checks, streamed bounded strict JSON and media validation on cookie-authenticated mutation APIs | Cross-origin, malformed, oversized and content-type regressions. Next Server Actions retain their built-in origin checks. |
| S5 | Private owner avatar bucket/policies with account and live-session fences | Real Storage valid-owner/revoked-owner matrix. Bucket exists only after forward SQL deployment. |
| S7, W7, W15 | Patched vendored SheetJS; worker timeout/cancellation; file/batch/entry/declared and actual expanded size/row/cell bounds; immutable file IDs and account transition isolation; transactional rerun-safe Strong/Hevy/MacroFactor writes | Dependency audit, adversarial expansion, parser, import and actual database retry/rollback tests. Partial failures stay visible. |
| W2, W6, W8 | Authenticated atomic publication and template RPCs; stable idempotency receipts, expected revisions, source association checks, nutrition replace/preserve semantics and account timezone | Real transaction rollback/idempotency/history/nutrition/ownership checks. No multi-write fallback remains. Requires forward SQL first. |
| W3, W5, W14 | Stable paging/chunking, explicit load failures, reachable Ops history, server food aggregates, durable audit intent before privileged mutations | Simulated hosted cap 37; export over 1,000 sets; real aggregate pagination/ACL. Interrupted Ops pending intents require reconciliation before retry. |
| W4, W10 | No fabricated dashboard fallback; actual trend/PR data; civil-time/unit/active-plan consistency | Data, UI and timezone tests. Missing/failed data is visibly unavailable. |
| W9 | Owner-scoped recoverable drafts/routines/overrides; safe unavailable storage; account-aware library refresh; leave warning and dirty baseline recovery | Storage/account transition regressions. Old browser-global routines cannot safely be attributed to an owner and are not silently assigned. |
| W11, W12 | Keyboard Add controls; topmost focus-trapped dialogs/Escape/restore; announcements and mobile nav labels; CSS/SVG visual updates under nonce CSP; responsive image props omit inline styles | UI plus desktop/mobile runtime, hydration and CSP checks. Only React's exact benign `display:none` streamed wrapper style receives a hash allowance; other ordinary inline attributes and untrusted scripts remain blocked. |
| W13 | Working homepage fragment navigation from other routes, article metadata/canonical URLs, sitemap/robots, responsive images and reduced motion | Public browser checks. Root rendering stays dynamic because a per-request script nonce is required; removing it blindly would break or weaken CSP. Hosted mobile Web Vitals still need measurement. |

## Coordinated release artifacts

Official client source pin: `2c25a4d78f66fb1347cfd68397f92c0132ba4c09` in
`vendor/api-client/provenance.json`, checked byte-for-byte before build.
SheetJS provenance and license handling are documented in [vendor README](../vendor/README.md).

The backend owns these seven **forward-only** migrations after the audited live
baseline. Do not replay older website migrations or edit applied migration history:

1. `20261005041913_secure_connect_ai_reliability.sql`
2. `20261005042043_web_builder_atomic_persistence.sql`
3. `20261005044229_atomic_history_imports.sql`
4. `20261005045102_flagged_food_aggregates.sql`
5. `20261005050037_flagged_food_open_count.sql`
6. `20261005063330_email_ownership_proof.sql`
7. `20261005073434_revoke_ai_grants_on_auth_change.sql`

Website candidate: PR #11.
Backend candidate: PR #67,
final source `c888bfd5f7b64c2e974f27688f452c2a2311ed38`.
The backend commit `b80e8503f619fd109d939035cf5f0adb90b14de3` passed a populated
old-17 upgrade, fresh 23-file replay, 16 database/catalog gates, zero SQL lint errors,
224 API unit tests and three separately enabled real Auth/API/Storage/native
integrations. Native private-avatar compatibility is commit
`7ca21c38c2a1eba2ddf3b615f7496b2ed0886ba7`. It passed 22 focused avatar/security
checks and the full Flutter suite: 1,828 passed, with four existing skips. Hosted
database and Flutter CI also passed that commit. Signed-device acceptance remains
explicitly pending in DQA-037.

The final follow-up passed a fresh 24-file replay, the affected SQL/Auth gates,
DB02 15/15, zero SQL lint errors, three real HTTP integrations, generated manifest
verification and API lint/types/format checks. The populated old-17 upgrade evidence
above remains the recorded first-six-migration run. Website candidate `a31e4c9`
also passed its hosted Vercel preview build; browser access to that preview was
blocked by the browser tool. Final GitHub head checks are reported on the PRs.

The credential-change migration revokes existing AI grants after an actual Saker
password or current-email change and requires a newly authenticated session before
creating another grant. A real Auth password update proves the old recovery SID
cannot create a grant before global logout; valid prior external tokens cannot
read or apply, owner B remains live, and fresh password sign-in reconnects. Ordinary
sign-in, metadata edits and requesting recovery mail preserve access. Only a private
per-owner transaction timestamp is retained, without hashes or tokens.

The backend release manifest and real-stack matrices are authoritative for replay
order and database verification. Check the actual hosted migration versions,
schema/grants and candidate commit before deploying. The website candidate must
not be enabled against the older non-atomic/RIR-incompatible database.

## Required hosted auth and connection settings

Read-only inspection found custom SMTP enabled on port 587, with a 60-second
per-user mail interval. Sender credentials remain secret. The existing provider
can be retained; no new mail provider or paid plan is needed by this code.

Observed gaps: signup confirmation off, redirect allowlist empty, default
ConfirmationURL templates, secure password change/current-password settings off.
Secure email change was already enabled. No social provider or anonymous login
needs to be enabled.

Correction (2026-11-15): leaked-password protection is **off** on the live
project. The Supabase security advisor reports it
(`auth_leaked_password_protection`), on 2026-11-14 and again on 2026-11-15.
Turning it on is a dashboard setting; on Supabase it needs a paid plan.

Deploy the callback/recovery code before changing templates or confirmation:

1. Add only the required first-party redirects:
   `https://app.saker.fit/auth/confirm?next=**`,
   `https://saker.fit/auth/confirm?next=**`,
   `https://app.saker.fit/auth/reset-password`, and
   `https://saker.fit/auth/reset-password`.
   Preserve separately verified native deep links. Do not allow arbitrary preview
   hosts or broad external destinations.
2. Signup template's link can be pinned to
   `https://app.saker.fit/auth/confirm?token_hash={{ .TokenHash }}&type=signup&next=/dashboard`.
   Recovery template's link can be pinned to
   `https://app.saker.fit/auth/reset-password?token_hash={{ .TokenHash }}&type=recovery`.
   Tokens must not be logged or embedded in screenshots/artifacts. Retain token
   hash verification rather than a same-device-only PKCE recovery requirement.
   Signup confirmation opens a landing page and consumes the token only after a
   same-origin Confirm email POST, preventing scanners/prefetch from spending it.
   Recovery likewise scrubs the URL and waits for Verify reset link before redemption.
3. Test delivery and one-use confirmation/recovery on a designated disposable
   account, including another device/browser and expired link. Then enable
   signup confirmation and provider password minimum 12. Preserve leaked-password
   protection, secure email change and existing rate controls.
4. Enable password/email-change security notifications only after verifying mail
   delivery. Enable provider secure password change and require-current-password with
   the tested native/email-recovery compatibility release after the delivery pilot.
   A normal bearer session alone must not replace the password. Keep recovery
   through the provider's genuine recovery session available; do not create an
   unrecoverable native login regression.
5. Add `https://app.saker.fit/connect-ai/callback` to the dedicated Auth0
   **first-party linking application** before setting
   `CONNECT_AI_CONNECTION_ORIGIN=https://app.saker.fit` in the website production
   environment. Retain the existing callback during the short old-flow transition.
   The MCP resource, delegation issuer and JWKS remain `https://saker.fit`; external
   assistant applications keep their existing resource/client configuration.
   Saker cookies remain host-only. No parent-domain cookie is introduced.

6. Configure the direct token-hash Magic Link template and run the one-time legacy
   ownership pilot described in [email ownership rollout](EMAIL_OWNERSHIP_ROLLOUT.md).
   `/auth/verify-email` sends only to the validated owner's current email; proof
   records only after successful provider redemption. Old confirmation timestamps
   and editable metadata grant nothing. Then explicitly call the service-only
   `saker_set_email_ownership_enforcement(true)`. Strict release is incomplete
   while this staged database policy remains OFF.
7. Install the reviewed [Auth0 post-login Action](../scripts/auth0/require-verified-email.cjs)
   for the dedicated linking application and MCP resource. Set its Action settings
   `LINK_CLIENT_ID` and `MCP_RESOURCE=https://saker.fit/mcp`. It uses the provider's
   actual `email_verified` value, denies unverified identities and issues only a
   boolean `https://saker.fit/email_verified` claim to ID/access tokens. Test it
   before enabling `CONNECT_AI_REQUIRE_VERIFIED_EMAIL=true` on the website.
   Old tokens without that signed claim must reauthorize with the same identity.
   No Management API credential, email-based identity merge or extra scope is added.

Supabase's [password security settings](https://supabase.com/docs/guides/auth/password-security)
and [Auth implementation](https://github.com/supabase/auth/blob/master/internal/api/user.go)
require the current password for ordinary sessions when enabled, while genuine
recovery sessions retain the email recovery path. Confirm the deployed provider
version and both website/native recovery behavior before turning these settings on.

Auth0 documents [verified-email access enforcement](https://support.auth0.com/center/s/article/enforcing-email-verification)
and [password-reset email ownership](https://support.auth0.com/center/s/article/auth0-password-reset-sets-email-verified-to-true-but-does-not-send-a-welcome-email).
If the separate AI verification email expired, users can start Connect again and
complete Forgot password on the AI login screen, then reconnect with that same
identity. The Saker verification page needs no password change or mass email.

Native Settings now requests recovery for the fresh provider-returned owner/email
through the existing email recovery flow. It rejects anonymous accounts, checks
live access, bounds failures and prevents overlapping unresolved sends. New signup
and recovery passwords use 12 Unicode codepoints and 72 UTF-8 bytes; existing login
validation and exact password spaces are preserved. Native account deletion opens
only `https://app.saker.fit/delete-account`, without credentials in the URL,
local data purge or a false completion result. These changes passed 27 focused
native checks and changed-file analyzer/format gates in `33aee97`.

The old `delete-account` Edge function must be retired in this same rollout. It
returns HTTP 410 with `not_deleted` and the secure website URL, performs no body,
Auth, Storage or database work, and prevents old clients from bypassing the
website's exact AI cleanup/checkpoints. Three actual-handler regressions, Edge TypeScript and format checks pass in
`c888bfd`; its 24-file manifest was regenerated and checked. Deploy that guard with
the secure website flow; publishing the API or native source alone does not replace
an Edge function.

Private avatar display uses caller-authenticated, no-store image retrieval.
The private bucket stays private; historical foreign objects, blocked profiles,
anonymous callers and revoked sessions are denied. Website uploads decode bounded
static pixels, normalize WebP and remove EXIF/location metadata. Native rendering
uses pinned authenticated downloads with redirect, size, dimension and session
cache protections; existing post-image references retain their original behavior.

Deletion recovery is documented in [receipt reconciliation](ACCOUNT_DELETION_RECONCILIATION.md).
A verified deletion with an unavailable final audit write is displayed as deleted
with a pending receipt. Exact receipt-only reconciliation never repeats deletion
or creates a new request. Unverified data/Auth steps never claim completion.

## Acceptance still required after deployment

Record the exact website/API/migration versions and sanitized pass/fail evidence:

- Actual ChatGPT safe read, write-disabled connection, exact owner approval/apply,
  lost response retry, revoked access, token expiration/renewal, separate owner and
  separate client isolation. Never run destructive fixture writes on a real athlete.
- Website publish → native device read → AI approved edit → fresh website load →
  native sync → republish, including duration, effort switches, nutrition, moved
  civil dates and unchanged started workout history.
- Signup mail, confirmation/resend, password recovery/global session invalidation,
  denied old Data API/Storage/API tokens, avatar upload, deletion failure/resume and
  exact AI retirement on a disposable authorized account.
- Idle cold start produces an actionable retry and eventually a correct safe read.
- Isolated backup/restore drill preserves immutable ownership, retired identities,
  connection/approval receipts and encryption/delegation keys. A restored retired
  identity must stay retired; an applied preview must not become a fresh write.
  Never test by clearing or restoring the production Redis namespace.
- Free operational alerts/runbook ownership and mobile performance measurements.

The target is a secure, tested, recoverable app with honest failure states. No
implementation or test matrix can guarantee zero future failures; production
readiness requires the deployed acceptance and recovery evidence above.
