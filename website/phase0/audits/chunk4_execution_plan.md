# Phase 0 Chunk 4 — Launch Compliance and Store-Readiness Plan

## Summary
- Current repo-backed blockers: Delete Account is still a placeholder in [account_settings_screen.dart](../sakerpro-android/lib/screens/settings/account_settings_screen.dart), the FAQ still says deletion is “coming soon” in [faq_screen.dart](../sakerpro-android/lib/screens/settings/faq_screen.dart), sign-up has no legal links in [login_screen.dart](../sakerpro-android/lib/screens/login_screen.dart), and the website privacy/terms pages still describe a different local-only product in [PrivacyPolicy.tsx](../../site-pages/PrivacyPolicy.tsx) and [TermsOfService.tsx](../../site-pages/TermsOfService.tsx). The iOS repo now does include HealthKit in [Runner.entitlements](../sakerpro-android/ios/Runner/Runner.entitlements), so the iOS batch is a signed-build verification/fix pass, not a greenfield HealthKit add.
- Defaults chosen: website legal pages become the canonical public source; account deletion is a hard delete of app-controlled auth/cloud/storage data on successful processing; Apple Health / Health Connect copies are explicitly disclosed as user-managed external systems; no redesign, no new moderation scope, no export feature in Chunk 4.
- Policy anchors: [Apple account deletion](https://developer.apple.com/support/offering-account-deletion-in-your-app/), [Apple App Privacy details](https://developer.apple.com/help/app-store-connect/manage-app-privacy/app-privacy-details), [Google account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111), [Google Health apps guidance](https://developer.android.com/health-and-fitness/guides/health-connect/publish/health-apps-on-google-play), [Google UGC moderation policy](https://support.google.com/googleplay/android-developer/answer/9876937).

## Important Interface Additions
- Supabase/backend: `account_deletion_requests` plus an authenticated `delete-account` Edge Function.
- Website: public `/privacy-policy`, `/terms-of-service`, `/account-deletion`, plus an authenticated `/delete-account` request page for the Google-required outside-app deletion path.
- Mobile: sign-up legal links/consent copy, real delete-account flow with fresh password confirmation, and a central local-data reset path reused by deletion and sign-out.

## A. Batch plan in exact order
1. Gate 0: verify live store-console answers, legal URLs, health-permission inventory, and deletion data map against the repos and Chunk 1 inventories.
2. Batch 1: legal/disclosure baseline. Rewrite canonical website legal pages for the mobile app, align in-app legal links/copy, add sign-up consent text, and remove all placeholder “coming soon” legal/deletion promises.
3. Batch 2: deletion backend + web deletion URL. Add the audited deletion function, storage cleanup, and authenticated website deletion page; keep the mobile delete button hidden until this is live.
4. Batch 3: mobile self-serve deletion + local purge. Replace the placeholder account screen flow, require fresh password confirmation, and clear sensitive local artifacts on deletion and sign-out.
5. Batch 4: Apple Health / platform blocker fix batch. Finalize iOS capability/signing verification, health permission copy, review-path polish, and any Android/iOS manifest or permission mismatches that can block store review.
6. Batch 5: store packet + pre-rotation go/no-go. Freeze legal URLs, deletion URL, App Store privacy answers, Play Data Safety + Health Apps declaration, reviewer notes/test accounts, and the final checklist that must pass before secrets rotation.

## B. What each batch changes
1. Gate 0: creates one source-of-truth matrix in `audits/phase0/chunk4/` for data categories, deletion scope, public URLs, health scopes, store-form answers, reviewer path, and external-system exclusions.
2. Batch 1: website policies become accurate for the cloud-backed mobile app; mobile settings/login/FAQ point to those pages; sign-up shows Terms/Privacy links and consent text; no new product surface beyond compliance copy.
3. Batch 2: the Edge Function deletes user-owned storage under avatar/post/passport prefixes, removes or relies on cascade for user-owned rows, deletes the Supabase auth user, records the attempt for audit/idempotency, and does not claim deletion inside Apple Health / Health Connect; the website provides the outside-app deletion path Google requires.
4. Batch 3: mobile adds the destructive-account flow, success/failure UX, and a reusable wipe that clears profile prefs, health prefs, onboarding drafts, notification/weather caches, temp files, image cache, and in-memory session caches.
5. Batch 4: verify/fix signed-build HealthKit capability, Info.plist wording, permission rationale text, health write-scope explanation, dead review-time links/placeholders, and any store-review-blocking permission mismatches.
6. Batch 5: finalize the exact store submission packet and go/no-go checklist; no functional feature work lands after this batch other than the separate final secrets/API rotation and the post-rotation smoke pass.

## C. Which repo(s) each batch touches
1. Gate 0: mobile repo audit docs; website repo audit inputs; Supabase/backend inventory only.
2. Batch 1: website repo + mobile repo.
3. Batch 2: Supabase/backend + website repo.
4. Batch 3: mobile repo + Supabase/backend.
5. Batch 4: mobile repo primarily; website repo only if a public support/review URL needs matching copy.
6. Batch 5: mobile repo audit docs + website repo final public URLs + Supabase/backend verification; store-console updates happen here but are not the source of truth.

## D. Which batches must ship together
- Batch 1 can ship alone.
- Batch 2 can ship alone internally, but it is not store-ready until Batch 3 is also live.
- Batch 2 and Batch 3 must both be live before any App Store / Play submission or reviewer build.
- Batch 4 must complete before Batch 5 because the store forms and reviewer notes must describe exact shipped health/permission behavior.
- Batch 5 must pass before final secrets rotation; do not rotate secrets earlier.

## E. Verification after each batch
1. Gate 0: every store-answer field, legal statement, health permission, storage prefix, and deletion target has an owner and repo-backed source.
2. Batch 1: public legal pages load over HTTPS, match the actual mobile product, and every in-app legal link resolves correctly; no user-facing copy still says deletion/export is “coming soon.”
3. Batch 2: deletion requested from the website succeeds on a seeded test user, removes auth + cloud rows + storage, leaves Apple Health / Health Connect untouched by design, and can be retried safely after a forced failure.
4. Batch 3: deletion initiated from mobile signs the user out, removes local sensitive artifacts, and reopening the app shows no prior account data; sign-out also clears the same local caches.
5. Batch 4: TestFlight/internal iOS build passes Apple Health permission flow, Android internal build passes Health Connect flow, and reviewer-critical paths have no dead ends or placeholder text.
6. Batch 5: App Store privacy answers, Play Data Safety, Health Apps declaration, UGC policy checks, deletion URL, reviewer notes, and seeded test accounts all match the release candidate exactly.

## F. Rollback risks
1. Batch 1: low risk, but inconsistent legal copy across app/website/store pages is a no-go.
2. Batch 2: high risk, because deletion can over-delete, under-delete, or leave orphaned auth/storage state.
3. Batch 3: medium-high risk, because a bad local purge can strand sessions or leave sensitive data on device.
4. Batch 4: medium risk, because permission/capability edits can silently break health sync or trigger review rejection.
5. Batch 5: low code risk but high operational risk; if the forms or URLs are wrong, submission stops rather than ships.

## G. Exact recommended first implementation batch
- Batch 1: legal/disclosure baseline.
- Reason: it is the lowest-blast-radius batch and it fixes the biggest current compliance mismatch first: the public website policies are currently for the wrong product while the mobile app already creates accounts, stores cloud data, syncs health data, and offers social/UGC. Deletion, store forms, and reviewer notes should be built on top of corrected canonical legal source, not before it.
- Exact contents: rewrite website Privacy Policy and Terms for the mobile app, add canonical legal URLs to mobile settings and sign-up, remove “coming soon” deletion/export claims, and create the Chunk 4 compliance matrix that later batches will reuse.

