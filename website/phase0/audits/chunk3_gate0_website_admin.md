A. Moderator identity model

Reviewer identity in this repo is the authenticated Supabase user from auth.users, not a separate moderator session or reviewer profile store. Login is normal email/password auth via actions.ts and session lookup in session.ts.
Admin access is granted by checking the signed-in user id against the is_admin RPC in isAdmin.ts, which reads the isolated user_roles table defined in 202603050001_official_event_badges.sql.
Admin mutations record reviewer identity as admin_user_id in admin_audit_logs through mutate.ts. The existing flagged-food review flow also writes reviewed_by as the same auth.users UUID in actions.ts against the table created in 202603050003_food_flags_review_system.sql.
Important mismatch: the database role model allows both admin and moderator in user_roles, but the web/admin repo only admits admin today. The gating path in admin.ts calls is_admin, not a broader reviewer check. So, in practice, moderators are not a live reviewer identity in this repo yet.
B. Server-side Supabase/admin access model

Service-role access exists in admin.ts. It is marked server-only and reads SUPABASE_SERVICE_ROLE_KEY from env.ts.
Session-scoped auth access uses the anon key through server.ts. That path is used for login/session and the is_admin authorization check.
Current admin reads are server-side. The admin pages under ops are server components, and their data loaders in queries.ts, dashboard.ts, and food-flags.ts all use the service-role client on the server.
Current admin writes are also server-side. Mutations run through server actions such as actions.ts and the shared wrapper in mutate.ts.
I did not find direct client-side Supabase admin reads or writes in the ops surface. The only client-initiated privileged flow I found is badge-generator-panel.tsx, which calls a server route; the privileged work remains server-side in app/api/ops/events/[id]/generate-badge/route.ts.
One caveat: the food-flags admin list uses a broad admin_raw_sql RPC from food-flags.ts. It is still server-only in this repo, but it is a powerful pattern and should not be assumed safe by default for future moderation surfaces.
C. Existing admin surfaces relevant to report review

The natural host surface is the existing ops panel under layout.tsx and admin-shell.tsx. It already provides dedicated admin navigation and server-side access control.
The best queue analogue is the flagged-foods list page in page.tsx. It already has:
filter bar and query-param filtering
open/resolved style status handling
newest-first review list behavior
drill-in links to a detail screen
The best detail analogue is app/ops/flagged-foods/[barcode]/page.tsx. It already follows the right shape for:
loading summary plus history
displaying reviewer notes and prior review state
exposing server-backed action forms
The existing audit surface in page.tsx is relevant as a secondary verification and forensic view, not as the primary review queue.
The dashboard in page.tsx already supports module tiles and an open-count pattern, which would naturally accommodate an Open Reports tile.
D. Existing moderation/reporting primitives if any

Existing reusable primitives:
user_roles role table and is_admin RPC in 202603050001_official_event_badges.sql
admin_audit_logs table in 202603040001_admin_share_schema_diff.sql
shared audited mutation wrapper in mutate.ts
food_flags and food_flag_reviews in 202603050003_food_flags_review_system.sql
What already exists is a food-data reporting/review pattern, not a social moderation system.
I found no existing primitives in this repo for:
post, comment, or user/profile reports
content_reports or equivalent generic report table
moderation_action_log separate from admin_audit_logs
hide or restore actions for posts or comments
social-account suspension state
moderator review pages for social content
report queue or report detail routes for launch-scope targets
Net: social reporting and moderation for Chunk 3 would be built from scratch in backend terms, but the web/admin UI can reuse the existing ops shell, list/detail layout, and audited server-action pattern.
E. Launch-blocking uncertainties

The biggest blocker is repo ambiguity. Your plan attachment says Batch 3 belongs in an external web/admin repo, but this workspace already contains the live admin surface under ops. That needs to be resolved before backend contracts are finalized, because it changes where the report queue and reviewer auth will actually live.
The second blocker is reviewer role scope. The database allows admin and moderator, but this repo only authorizes admin. Before backend work starts, the team needs to decide whether launch reviewers are admin-only or admin-plus-moderator. That affects RPC authorization, UI gating, and audit semantics.
I could not independently verify the exact older Chunk 2B baseline SQL artifacts named in the plan because those files are not present in this workspace. That does not contradict your statement that the hardening is live, but it does mean this repo alone cannot prove the exact v79 and v82 baseline.
There is no existing admin-safe private media review path for social/passport content in this repo. The badge preview route in app/api/ops/events/[id]/generate-badge/route.ts shows the pattern for server-gated asset access, but Batch 3 will still need a deliberate reviewer media-preview path once private social media is in scope.
The current admin audit wrapper treats audit insert failure as non-fatal in mutate.ts. That is acceptable for current ops tooling, but for moderation actions you should decide up front whether failed audit logging must block the action.
F. Exact recommended admin surface for Chunk 3 Batch 3

Recommended queue route: page.tsx should be used as the model, but the actual new surface should be app/ops/reports/page.tsx.
Recommended detail route: app/ops/flagged-foods/[barcode]/page.tsx should be used as the model, but the actual new surface should be app/ops/reports/[id]/page.tsx.
Recommended shared chrome: reuse layout.tsx, admin-shell.tsx, and the existing FilterBar/form patterns already used in the flagged-food flows.
Recommended action path: server actions under app/ops/reports/actions.ts, following the same server-gated pattern as actions.ts, with reviewer identity taken from the current authenticated auth.users id.
Recommended dashboard integration: add a Reports module link and an Open Reports count on page.tsx.
Recommended audit integration: keep page.tsx as the cross-check view for moderation actions, not the primary operator workflow.
Gate 0 result: this repo is already structurally capable of hosting Batch 3 in its current ops surface, but two decisions should be treated as go or no-go before backend work begins: whether reviewer access is admin-only versus moderator-capable, and whether this repo or a separate external admin repo is the actual launch home for the report-review UI.