# App Hub Home Plan

## Summary

Create `app.saker.fit/` as the authenticated Saker platform dashboard while preserving:

- `saker.fit/` as the marketing homepage.
- `app.saker.fit/builder` and existing `saker.fit/builder`.
- `/arena` rewrites to the separate `saker_connect` deployment.
- Current strict CSP, with Arena-only CSP, `connect-src blob:`, and Bluetooth allowances scoped to `/arena`.

Because this repo serves both `saker.fit/` and `app.saker.fit/`, Vercel domain assignment alone is not enough for different root pages. Requests to `app.saker.fit/` should be host-rewritten internally to `/dashboard`; `app/page.tsx` remains the public marketing root.

## Routing And App Structure

Recommended routes:

- `saker.fit/` -> existing marketing homepage.
- `saker.fit/builder` -> existing Builder route, unchanged.
- `app.saker.fit/` -> internal rewrite to `/dashboard`, authenticated.
- `app.saker.fit/builder` -> existing `app/builder/page.tsx`, unchanged.
- `app.saker.fit/arena` -> `${SAKER_ARENA_ORIGIN}/arena`.
- `app.saker.fit/arena/:path*` -> `${SAKER_ARENA_ORIGIN}/arena/:path*`.
- Future platform routes: `/calendar`, `/activities`, `/settings`.

App Router layout:

```text
app/page.tsx                         # existing marketing root
app/builder/page.tsx                 # existing full-screen Builder
app/(platform)/layout.tsx            # authenticated SakerAppShell wrapper
app/(platform)/dashboard/page.tsx    # app.saker.fit/ via host rewrite
app/(platform)/calendar/page.tsx     # future platform route
app/(platform)/activities/page.tsx   # future platform route
app/(platform)/settings/page.tsx     # future platform route
app/(platform)/_components/...       # SakerAppShell and dashboard cards
lib/app-hub/...                      # dashboard types and data mappers
```

Routing implementation details:

- `lib/security/policy.mjs` owns `isAppHost()` and `shouldServeAppDashboard()`.
- `proxy.ts` rewrites only `app.saker.fit/` to `/dashboard` before the response is returned, while keeping the existing Supabase session refresh and security header path.
- The current `builder.saker.fit` root redirect to `https://app.saker.fit/builder` remains unchanged.
- Arena rewrites stay unconditional `beforeFiles` rewrites for reliability.

Required env vars:

- In `saker_website`: `SAKER_ARENA_ORIGIN=https://<saker_connect-production-origin>` with no trailing slash.
- In `saker_connect`: `VITE_BASE_PATH=/arena/`.
- `app.saker.fit` belongs only to the `saker_website` Vercel project.

## Dashboard Components And Interfaces

Hub-1 dashboard and shell components:

- `SakerAppShell`
- `DashboardPage`
- `UpNextHero`
- `ProgressionSnapshot`
- `QuickLaunchCarousel`
- `SuggestedWorkoutCard`
- `ActivitySidebar`
- `ActiveFriendsArenaCard`
- `PrivacyVisibilityToggle`
- `EmptyStatePlannerPrompt`

Core prop types live in `lib/app-hub/types.ts` and keep components decoupled from Supabase fetches:

- `PlannerObjective`
- `SuggestedWorkout`
- `ProgressSnapshot`
- `RecentActivity`
- `FriendPresence`
- `PrivacyState`
- `CtaAction`

CTA mapping:

- Endurance planned workout -> `/arena?workoutId=<plannedWorkoutId>`.
- Strength planned workout -> `/builder/session?workoutId=<plannedWorkoutId>` later; use `/builder` until session routing exists.
- Open Builder -> `/builder`.
- Free Ride -> `/arena?mode=free_ride`.
- Free Run -> `/arena?mode=free_run`.
- No plan -> `Plan Today` linking to `/builder`.

## Navigation/Layout-1: Global Saker App Nav

`SakerAppShell` is the single logged-in app navigation wrapper for the Saker platform surface. It owns the global left navigation, active route highlighting, mobile drawer behavior, collapsed desktop rail mode, and sidebar account footer.

Global nav entries:

- Dashboard -> `/` on `app.saker.fit`, `/dashboard` on preview or direct non-app hosts.
- Builder -> `/builder`.
- Arena -> `/arena`.
- Calendar -> `/calendar`.
- Activities -> `/activities`.
- Settings -> `/settings`.

Route ownership:

- `app.saker.fit/` is host-rewritten to `/dashboard` and rendered inside `app/(platform)/layout.tsx`.
- `app.saker.fit/calendar`, `/activities`, and `/settings` are authenticated platform routes inside `app/(platform)`.
- `app.saker.fit/builder` uses the same Builder route as `saker.fit/builder`, but on the app host it is wrapped by `SakerAppShell` in dense mode with the global sidebar collapsed by default.
- `saker.fit/builder` remains the standalone full-screen Builder route.
- `app.saker.fit/arena` remains a proxy to `saker_connect`; this repo only owns the nav link, rewrite, and Arena-specific headers.
- `saker_connect` stays a separate deployment and must keep `VITE_BASE_PATH=/arena/`.

Builder integration expectations:

- The global app sidebar contains platform navigation plus the current user identity and sign out in the footer.
- Top bars are page-specific. Dashboard stays lightweight; Builder owns dense Builder actions only.
- Builder keeps its own template library, tool palette, session editor, and plan controls inside the Builder workspace.
- Builder action groups are Plan Actions (`Import`, `AI Generate`, `Load Plan`), Validation (`Errors`, `Completed`), Export/Sync (`Export`, `Export Athlete Profile`, `Send to Device`), and Settings (`Settings`).
- Builder's toolbox is the Builder-only source palette and stays to the left of the plan canvas. It is separate from the global app sidebar and should not move workout templates to the right side.
- Builder can run embedded beside the collapsed app rail on `app.saker.fit/builder`, or full-screen on non-app hosts.

Arena integration expectations:

- Arena routes are proxied by `next.config.mjs` beforeFiles rewrites.
- Arena keeps its route-specific CSP, including `connect-src blob:` for world asset loading, and Bluetooth permission policy.
- Arena does not inherit `SakerAppShell` until `saker_connect` implements a compatible in-app navigation contract or host integration.

## Data, Supabase, And Security

Hub-1 uses mock/fallback data after authentication. Hub-2 should add live Supabase reads through server components and RLS-safe anon/server clients.

Data plan:

- `app/(platform)/layout.tsx` calls `requireUser()` and treats anonymous Supabase users as signed out through existing auth helpers.
- Use `createSupabaseServerClient()` for dashboard loaders. Do not use service-role keys.
- Load profile from `user_profiles` using known fields such as `timezone` and `unit_system`; use auth metadata for display fallback.
- Load today's objective from active `training_programs` plus current `planned_workouts`, using profile timezone when available.
- Load recent activities from existing `workout_sessions`, `workouts`, and `health_activities`; later extract shared normalizers from `builder/completedActivities.ts` into `lib/activities`.
- Compute weekly mileage, strength tonnage, recent PR placeholders, and compliance from existing activity/planner tables where possible.
- Friend Arena presence and privacy settings stay mocked/private by default until future tables or Realtime presence contracts exist.

Future migrations likely needed, but not in Hub-1:

- `user_privacy_settings` for activity visibility and Arena presence visibility.
- Arena presence storage or Realtime channel conventions.
- PR/progression summary tables or RPCs if raw activity aggregation becomes too expensive.

Security plan:

- Keep existing nonce CSP for normal app routes.
- Keep Builder's scoped `style-src-attr 'unsafe-inline'` exception only for Builder paths/host.
- Keep Arena path-specific CSP with `script-src 'self'`, `connect-src blob:`, worker support, exact Supabase/Arena origins, and Bluetooth permission only on `/arena`.
- Social/activity sidebar defaults to private data only.
- Never expose `SUPABASE_SERVICE_ROLE_KEY` or add a `NEXT_PUBLIC_` service key.

## Phased Implementation

1. **Hub-1: Shell and mock dashboard**
   - Add host-aware `/` -> `/dashboard` rewrite for `app.saker.fit`.
   - Add authenticated platform layout, SakerAppShell navigation, and dashboard components with mock/fallback props.
   - Keep `/builder`, `/arena`, and marketing root behavior unchanged.

2. **Navigation/Layout-1: Unified Saker App Shell Navigation**
   - Add one global Saker app nav with Dashboard, Builder, Arena, Calendar, Activities, and Settings.
   - Add active route highlighting, mobile drawer behavior, and collapsed desktop rail mode.
   - Wrap Builder in the collapsed shell only on `app.saker.fit/builder`; preserve standalone `saker.fit/builder`.
   - Keep Arena as a proxied `saker_connect` route with its existing CSP and permissions policy.

3. **Hub-2: Live user, planner, and activity data**
   - Add server dashboard loaders for profile, today's planned workout, recent activities, and basic weekly metrics.
   - Preserve mock fallback when planner data is missing or a query fails.

4. **Hub-3: Builder/Arena deep links**
   - Wire CTA generation for endurance, strength, free ride, free run, and open Builder.
   - Defer `/builder/session` behavior until Builder has a supported session-start route.

5. **Hub-4: Privacy-aware activity sidebar**
   - Add persisted privacy settings after schema approval.
   - Keep private defaults and no public social leakage.

6. **Hub-5: Arena presence**
   - Integrate friends-active state through Supabase Realtime or an approved presence table.
   - Respect privacy settings before rendering anyone as active.

7. **Hub-6: Polish and responsiveness**
   - Finish empty states, mobile shell, loading skeletons, keyboard/focus states, and visual QA.

## Test Plan And Assumptions

Test coverage:

- `app.saker.fit/` renders authenticated dashboard and redirects signed-out users to `/login?next=/`.
- `saker.fit/` still renders marketing homepage.
- `app.saker.fit/builder` and `saker.fit/builder` still load Builder.
- `app.saker.fit/arena` and `/arena/assets/...` still proxy to `SAKER_ARENA_ORIGIN/arena...`.
- CSP tests verify normal app routes keep nonce CSP without `connect-src blob:`, Builder keeps only its scoped style-attribute exception, and Arena keeps its path-specific CSP without wildcard `connect-src` origins.
- Auth tests cover anonymous users as signed out.
- Dashboard component tests cover planned endurance, planned strength, no-plan, mock fallback, and private social state.
- Shell navigation tests cover active route state, collapsed Builder rail mode, and mobile drawer links.
- Preview deployment checks include `/dashboard` directly, because production host rewrite only appears on `app.saker.fit`.
- Mobile checks cover sidebar collapse, top nav, hero CTA, carousel, and activity sidebar stacking.

Assumptions/defaults chosen:

- `app.saker.fit/` is authenticated-only; signed-out and anonymous users redirect to login.
- Hub-1 ships with mock/fallback dashboard data, not schema changes.
- Dashboard canonical nav href is `/` on `app.saker.fit`; `/dashboard` remains an internal implementation route and preview/debug fallback.
- Existing Arena rewrite and CSP logic are preserved.
- First implementation phase is **Hub-1: routing, authenticated SakerAppShell, and mock dashboard skeleton**.
