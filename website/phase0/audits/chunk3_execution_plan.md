## Plan: Phase 0 Chunk 3

Launch-ready abuse controls should stay manual-review driven and tightly bounded: add a generic report control-plane first, then the minimal moderator action/enforcement layer, then the web/admin review UI, and only after that expose report submission in mobile. This keeps user-visible reporting behind a live reviewer path and avoids widening into trust-and-safety systems that are not needed for launch.
Launch moderation UI lives in the current website repo under /ops

Launch reviewer access is admin-only

No separate moderator role in Phase 0 / launch scope
### A. Batch plan in exact order
1. Gate 0: moderation contract verification. Confirm the external web/admin repo’s auth model, current server-side Supabase access pattern, and where reviewer identity will come from for audit logging. Confirm Chunk 2B social/privacy/media migrations are the live baseline, since moderation hiding must hook into the hardened feed/profile/media paths rather than pre-hardening code.
2. Batch 1: additive Supabase report control-plane. Add the report data model, report submission RPC(s), reporter-side anti-abuse checks, and admin-safe read projections, but do not expose report UI yet.
3. Batch 2: additive Supabase moderation action and enforcement layer. Add moderator-only action RPCs, action audit logging, moderation-hidden state on posts/comments, and a minimal social-account restriction mechanism for abusive users; wire the existing social/profile/search/media helpers to respect those states.
4. Batch 3: external web/admin report-review tooling. Build the minimal moderator queue/detail/action UI against the Batch 1 and Batch 2 backend APIs.
5. Batch 4: mobile report submission cutover. Add report entry points for user/profile, post, and comment flows using the already-live backend and admin review path, plus one small user-protection affordance where it fits naturally.

### B. What each batch changes
1. Gate 0 changes nothing in code. Required outcomes:
- Verify how moderator identity is represented today in the external web/admin repo: shared auth.users account, custom admin session, or server-only service role with separate reviewer identity storage.
- Verify the external web/admin repo can call server-side Supabase APIs without exposing service keys client-side.
- Verify Chunk 2B is the enforcement baseline for social visibility and private media: [supabase_v79_phase0_chunk2b_batch3.sql](supabase_v79_phase0_chunk2b_batch3.sql) and [supabase_v82_phase0_chunk2b_batch5_private_media.sql](supabase_v82_phase0_chunk2b_batch5_private_media.sql).
- Verify there is still no existing social report/moderation schema beyond the food-reporting pattern in [supabase_v47_food_integrity.sql](supabase_v47_food_integrity.sql).
- Verify launch scope is limited to reports on posts, comments, and user/profile surfaces. Passport/social images are moderated through their parent post or reported user surface, not through a standalone image-review product.

2. Batch 1 changes:
- Supabase/backend schema:
  - Add a generic report table, for example `content_reports`, keyed by reporter plus `(target_type, target_id)` with a partial unique index preventing duplicate open reports from the same reporter.
  - Store report reason, optional reporter note, target owner id snapshot, target preview snapshot, report status, and reviewer/result metadata fields needed later by the admin flow.
  - Add a separate immutable moderation audit/event table, for example `moderation_action_log`, even before actions are live, so the control-plane shape is stable from the start.
- Supabase/backend RPCs:
  - Add a single authenticated report submission RPC, for example `submit_content_report(target_type, target_id, reason, note)`.
  - The RPC must validate authentication, reject self-reporting, validate that the target currently exists and is visible to the reporter, normalize reason values, cap note length, and make duplicate submissions idempotent.
  - Add reporter-side rate limits appropriate for launch: per-account daily cap, short-window burst cap, and one-open-report-per-target-per-reporter. Keep this DB-enforced; do not rely on client throttling.
  - Add admin-safe queue/detail projection RPCs or views as additive read scaffolding if that simplifies the later web/admin implementation.
- Launch-scope anti-abuse controls in this batch:
  - No third-party moderation.
  - No auto-hide, auto-ban, ML scoring, device fingerprinting, CAPTCHA, phone verification, or appeal workflow.
  - No report notifications to end users.
- Mobile/web changes: none yet.
- Live verification:
  - Valid reports insert once and duplicates do not create extra open rows.
  - Self-reports, nonexistent targets, hidden/inaccessible targets, over-limit bursts, and oversized notes are rejected.
  - Admin-safe projections return enough context to review without requiring raw direct table reads from the external web/admin repo.

3. Batch 2 changes:
- Supabase/backend schema and enforcement:
  - Add explicit moderation-hidden fields to `user_posts` and `post_comments` instead of overloading owner-delete semantics. Posts already use owner soft delete in [supabase_v28_social_feed_notifications.sql](supabase_v28_social_feed_notifications.sql); comments currently rely on delete-only semantics there and need their own moderation hide state.
  - Add a minimal social-account moderation table or restriction fields for user-level actions, with launch scope limited to social suspension and search/profile suppression rather than full auth/account disable.
  - Extend the hardened social helpers/RPCs from [supabase_v79_phase0_chunk2b_batch3.sql](supabase_v79_phase0_chunk2b_batch3.sql) so moderation-hidden posts/comments disappear from feed, profile feed, post detail, comment reads, likes/interactions, and any signed-media resolution path that depends on post visibility.
  - Extend search/profile lookup paths so a socially suspended profile no longer appears in user discovery and no longer exposes its social surfaces cross-user while suspension is active.
- Supabase/backend moderator-only actions:
  - Add review/status actions: `mark_report_under_review`, `resolve_report_no_action`, `dismiss_report`.
  - Add minimal moderation actions: `hide_post`, `restore_post`, `hide_comment`, `restore_comment`, `suspend_social_account`, `lift_social_suspension`.
  - Require reviewer note for destructive actions and write every action to the immutable audit log.
  - Ensure image access follows moderation state transitively: if a post is moderation-hidden, its attached social/passport media must stop resolving through normal app read paths.
- Mobile/web changes: none yet.
- Live verification:
  - Hidden posts disappear from social feed, user feed, post detail, and signed-media reads.
  - Hidden comments disappear from comment trees and cannot be liked/replied to.
  - Suspended accounts cannot create new social posts/comments and do not appear in search or cross-user social/profile surfaces.
  - Every moderator action is auditable and reversible.

4. Batch 3 changes:
- External web/admin repo only:
  - Build a minimal report queue page with filters for open/under-review/resolved, target type, reason, and newest-first ordering.
  - Build a minimal report detail view with reporter count, reason history, reporter notes, target owner info, target preview snapshot, and media preview for post/user surfaces where available.
  - Wire action buttons to the Batch 2 moderator RPCs: dismiss/no-action, hide/restore post, hide/restore comment, suspend/lift social account.
  - Record reviewer notes and resolution status from the UI; do not rely on direct manual SQL edits for launch operations.
- Explicitly exclude from launch admin scope:
  - bulk actions
  - assignment/work queues
  - SLA tracking
  - end-user appeals
  - external moderation vendors
  - unrelated admin redesign
- Live verification:
  - Reviewers can process a seeded report from open to resolved entirely in the web/admin UI.
  - Reviewer identity is captured correctly in the audit trail.
  - Hidden content and suspended-user actions taken in the admin UI are reflected immediately in the app-facing backend behavior.

5. Batch 4 changes:
- Mobile repo only, on top of the live backend/admin path:
  - Add `reportUser`, `reportPost`, and `reportComment` service calls in [lib/services/social_service.dart](lib/services/social_service.dart).
  - Add the lowest-risk report entry points:
    - User/profile report from the existing profile overflow in [lib/screens/user_profile_view_screen.dart](lib/screens/user_profile_view_screen.dart).
    - Post report from [lib/screens/post_detail_screen.dart](lib/screens/post_detail_screen.dart).
    - Comment report from [lib/screens/post_detail_screen.dart](lib/screens/post_detail_screen.dart) using the existing comment action area or a lightweight overflow/long-press path.
  - Reuse existing success/error UX patterns from [lib/screens/product_preview_sheet.dart](lib/screens/product_preview_sheet.dart) so the launch UI stays small and consistent.
  - Keep dashboard feed-card redesign out of scope. [lib/screens/dashboard_screen.dart](lib/screens/dashboard_screen.dart) currently has no social overflow menu, so launch should route post reporting through post detail instead of expanding feed-card chrome.
  - Add one small user-protection affordance where it already fits: after a successful user/profile or post report, optionally offer block-user using the existing block flow rather than inventing new safety UX.
- Explicitly exclude from launch mobile scope:
  - report-from-feed-card overflow redesign
  - standalone image-report flow
  - reporter status inbox
  - push/email updates about report outcomes
- Live verification:
  - A user can report a profile, post, and comment from mobile without app restart or schema drift.
  - Duplicate reports resolve to a stable success/already-reported UX.
  - Existing block, delete, like, comment, and navigation flows remain unchanged.

### C. Which repo(s) each batch touches
1. Gate 0:
- Supabase/backend live project for verification only.
- Mobile repo for reference only: [lib/services/social_service.dart](lib/services/social_service.dart), [lib/screens/user_profile_view_screen.dart](lib/screens/user_profile_view_screen.dart), [lib/screens/post_detail_screen.dart](lib/screens/post_detail_screen.dart).
- External web/admin repo for architecture verification only.

2. Batch 1:
- Supabase/backend only.
- Primary schema/pattern anchors in this repo: [supabase_v47_food_integrity.sql](supabase_v47_food_integrity.sql), [supabase_v27_social_profiles_follows_blocks.sql](supabase_v27_social_profiles_follows_blocks.sql), [supabase_v28_social_feed_notifications.sql](supabase_v28_social_feed_notifications.sql), [supabase_v34_privacy_and_routine_sharing.sql](supabase_v34_privacy_and_routine_sharing.sql), [supabase_v79_phase0_chunk2b_batch3.sql](supabase_v79_phase0_chunk2b_batch3.sql).
- No mobile repo code and no external web/admin repo code should change in this batch.

3. Batch 2:
- Supabase/backend only.
- Primary enforcement anchors in this repo: [supabase_v79_phase0_chunk2b_batch3.sql](supabase_v79_phase0_chunk2b_batch3.sql), [supabase_v82_phase0_chunk2b_batch5_private_media.sql](supabase_v82_phase0_chunk2b_batch5_private_media.sql), [supabase_v28_social_feed_notifications.sql](supabase_v28_social_feed_notifications.sql).
- No mobile repo code and no external web/admin repo code should change in this batch.

4. Batch 3:
- External web/admin repo primarily.
- Supabase/backend only for verification and, if needed, minor query-shape adjustments discovered during UI hookup.
- This mobile repo is not expected to change.

5. Batch 4:
- Mobile repo primarily: [lib/services/social_service.dart](lib/services/social_service.dart), [lib/screens/user_profile_view_screen.dart](lib/screens/user_profile_view_screen.dart), [lib/screens/post_detail_screen.dart](lib/screens/post_detail_screen.dart), and only if required for a shared dialog/sheet model any supporting model/widget files already used by those screens.
- Supabase/backend for final end-to-end verification only.
- External web/admin repo must already be live, but should not need new code in this batch.

### D. Which batches must ship together
- Batch 1 can ship alone because it is additive backend scaffolding and is not yet user-visible.
- Batch 2 can ship alone if it remains admin-only and is verified with seeded/manual calls, but it should be treated as preparation for Batch 3 rather than a user-facing release.
- Batch 3 and Batch 4 should not be inverted. Do not expose mobile report submission before the web/admin review flow is live.
- Recommended launch coupling:
  - Internal rollout: Batch 1, then Batch 2, then Batch 3.
  - First user-visible rollout: Batch 4 only after Batch 3 has been verified in production or the launch environment.
- If the team does not want any period where reports require SQL-console/manual review, treat Batch 3 and Batch 4 as the same launch release.

### E. Verification after each batch
1. Gate 0 go/no-go:
- Go only if the reviewer-auth/audit model is known and the external web/admin repo’s server-side Supabase access pattern is confirmed.
- No-go if moderator identity cannot be written reliably to the audit log or if Chunk 2B social/media enforcement is not the live baseline.

2. After Batch 1:
- Verify `submit_content_report` succeeds for a visible foreign post/comment/user and records the expected snapshot fields.
- Verify self-report, duplicate open report, hidden target, nonexistent target, and rate-limit abuse cases fail.
- Verify admin-safe queue/detail reads work without direct authenticated table access.

3. After Batch 2:
- Seed a report and exercise every moderator action through RPC calls.
- Verify hidden post/comment enforcement across feed, post detail, comment trees, likes, and media reads.
- Verify social suspension blocks new posts/comments and removes the account from search/cross-user social profile access.
- Verify restore/lift actions fully reverse the moderated state.

4. After Batch 3:
- Process seeded reports end-to-end in the web/admin UI for each target type.
- Verify reviewer notes, action type, reviewer identity, and timestamps are written correctly.
- Verify media previews in admin remain accessible for reviewers without re-opening public media access to normal users.

5. After Batch 4:
- Verify profile, post, and comment report submission flows on mobile with success, duplicate, and failure states.
- Verify the report UI is absent from owner-only paths where it should not appear.
- Verify block-user still works from [lib/screens/user_profile_view_screen.dart](lib/screens/user_profile_view_screen.dart) and any added optional block shortcut does not regress navigation or snackbars.
- Smoke-test normal social flows so the added menus/actions do not regress post detail, comments, or profile viewing.

### F. Rollback risks
1. Gate 0 has no rollback risk because it changes nothing.
2. Batch 1 rollback risk is low. The main risk is schema/RPC drift in the report submission contract; because the batch is additive and not user-visible yet, it is easy to pause there.
3. Batch 2 rollback risk is high. It touches core social visibility, comment reads, search/profile discovery, and private media gating. A bad release here can silently hide legitimate content or leave moderated content still reachable.
4. Batch 3 rollback risk is medium. The main risk is a broken reviewer workflow despite the backend being live; if Batch 3 is unstable, do not ship Batch 4.
5. Batch 4 rollback risk is medium. Once users can submit reports, the team needs the review queue to stay healthy; rolling back mobile while leaving backend/admin live is safe, but rolling mobile forward without reviewer readiness is not.

### G. Exact recommended first implementation batch
1. Recommended first implementation batch: Batch 1, the additive Supabase report control-plane.
2. Why it goes first:
- It creates the reporting contract, dedupe rules, and anti-abuse guardrails without changing app behavior yet.
- It gives the external web/admin repo and mobile repo a stable backend target before any UI work starts.
- It keeps the first implementation release low-blast-radius while preserving the safer overall order of backend first, reviewer tooling second, user-facing report UI last.
3. Exact Batch 1 contents:
- Add the generic report table and immutable moderation action log.
- Add `submit_content_report` with target validation, self-report rejection, duplicate-open idempotency, note limits, and DB-enforced rate limits.
- Add additive admin-safe read projections for the upcoming review queue/detail UI.
- Verify the control-plane with seeded post/comment/user targets before moving to moderation actions or UI work.
