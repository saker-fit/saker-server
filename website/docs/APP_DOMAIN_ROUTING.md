# app.saker.fit Domain Routing

`app.saker.fit` is the canonical Saker platform domain. Signed-in users see the
full account shell; signed-out users see the same platform rail in Guest mode.

## Ownership

- `saker_website` owns `app.saker.fit`.
- `app.saker.fit` is owned by the Vercel project that deploys this `saker_website` repo.
- Arena is hosted by a separate Vercel project that deploys the `saker_connect` repo.
- Do not move `saker_connect` into this repo and do not merge the codebases.

## Routes

- `https://app.saker.fit/builder` is served by this repo's existing Next.js Builder route at `app/builder/page.tsx`.
- `https://builder.saker.fit` redirects permanently to `https://app.saker.fit/builder`.
- `https://app.saker.fit/arena` is proxied from this repo to `SAKER_ARENA_ORIGIN/arena`.
- `https://app.saker.fit/arena/:path*` is proxied to `SAKER_ARENA_ORIGIN/arena/:path*`, preserving the `/arena` prefix.
- `https://app.saker.fit/calendar` and `/activities` are account platform routes owned by this repo. Signed-out users stay in the shell and see an auth wall.
- `https://app.saker.fit/settings` is the account, preferences, privacy, connections, export, and deletion controls route owned by this repo. Signed-out users stay in the shell and see an auth wall.

The Arena rewrites are intentionally unconditional `beforeFiles` rewrites. Earlier host-scoped matching was removed for reliability after `app.saker.fit/arena` returned 404 while the Arena origin worked directly. Host scoping can be reintroduced later if domain-specific routing is needed and verified in production.

The production Arena origin is configured with the server-only `SAKER_ARENA_ORIGIN` environment variable. It must point to the production `saker_connect` origin with no trailing slash. If it is not set, `next.config.mjs` falls back to:

```env
SAKER_ARENA_ORIGIN=https://saker-connect.vercel.app
```

Use the stable production Vercel domain for the `saker_connect` project, not a branch preview URL.

## DNS

Configure DNS so `app.saker.fit` points at the Vercel project for this `saker_website` repo:

- Add `app.saker.fit` as a production domain on the `saker_website` Vercel project.
- Add `builder.saker.fit` to the same Vercel project so the host-scoped redirect can execute.
- Create the DNS record requested by Vercel for `app.saker.fit`.
- Keep the Arena deployment on its own `saker_connect` Vercel project and set `SAKER_ARENA_ORIGIN` in the `saker_website` project to that production origin.

The `saker_connect` project does not need to own `app.saker.fit`; it only needs a stable HTTPS origin that this project can rewrite to.

## Arena Vite Base Path

Deploy `saker_connect` with:

```env
VITE_BASE_PATH=/arena/
```

With that base path, this repo's rewrite maps Arena requests as follows:

- `https://app.saker.fit/arena` -> `SAKER_ARENA_ORIGIN/arena`
- `https://app.saker.fit/arena/assets/...` -> `SAKER_ARENA_ORIGIN/arena/assets/...`

No root `/assets`, `/sw.js`, or `/manifest` paths are needed on `app.saker.fit`. Arena assets, manifests, offline files, and service worker scope should stay under `/arena`.

## App Shell Navigation

The platform surface uses `SakerAppShell` as the single global navigation wrapper. The left sidebar is the only global navigation and account surface. It supports authenticated, guest, and session-pending footer states. It owns:

- Dashboard -> `/` on `app.saker.fit` and `/dashboard` on preview/debug hosts.
- Builder -> `/builder`.
- Arena -> `/arena`.
- Calendar -> `/calendar`.
- Activities -> `/activities`.
- Settings -> `/settings`.
- User identity and sign out in the authenticated footer.
- Guest identity, sign-in, and create-account CTAs in the signed-out footer.

Dashboard, Calendar, Activities, and Settings are visible in Guest mode but remain account-only. Signed-out requests render a shell-contained auth wall and do not load account-owned data. Builder and Arena are visible in Guest mode; Builder keeps its existing local guest behavior and account-backed actions remain gated.

`app.saker.fit/builder` keeps the same Builder implementation but wraps it in `SakerAppShell` dense mode with the left rail collapsed by default. Signed-out app-host Builder users see the Guest shell. `saker.fit/builder` remains standalone and full-screen, so the public Builder behavior is preserved.

Top bars are page-specific only. Dashboard may use the platform top bar for lightweight page context and search. Builder owns its dense action toolbar inside the Builder workspace, grouped as plan actions, validation, export/sync, and settings. Account and sign-out controls must not be duplicated in the app-host Builder toolbar because they belong in the global sidebar footer.

Builder's internal toolbox is not global navigation. It stays directly to the left of the plan canvas as the Builder-only source palette for workout templates, recovery templates, and saved routines. The app-host Builder layout is:

```text
[Global Saker Sidebar] [Builder Toolbox] [Plan Canvas]
```

Arena is not wrapped by the Next.js app shell because it is served by the separate `saker_connect` deployment through the `/arena` proxy. Arena mirrors the platform rail locally for the lobby and hides it in the active world. This repo continues to own only the `/arena` link, rewrites, and route-specific security headers.

The shared visual and interaction contract for Builder, Arena, Dashboard, Calendar,
Activities, and Settings is documented in
[`SAKER_PRODUCT_UI_CONTRACT.md`](./SAKER_PRODUCT_UI_CONTRACT.md). Arena mirrors
that contract locally in `saker_connect`; it does not import code from this repo.

## Arena Security Headers

Normal Next.js routes use the nonce-based CSP from `proxy.ts` and `lib/security/policy.mjs`:

```text
script-src 'nonce-...' 'strict-dynamic'
```

The builder route keeps the nonce-based script policy, but additionally allows
style attributes with `style-src-attr 'unsafe-inline'` because its React/DnD
surface uses inline style attributes for drag state, positioning, and runtime
accent colors. That allowance is scoped to `/builder` and `builder.saker.fit`.

That policy is intentionally strict for the Next.js app, but it blocks Arena when Arena is proxied under `app.saker.fit/arena`. The Arena app is built by Vite and loads static module scripts such as `/arena/assets/index-*.js`; those script tags are emitted by the proxied Vite HTML and do not carry the Next.js nonce.

For that reason, `/arena` and `/arena/:path*` get a route-specific CSP. The Arena policy keeps `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, and `frame-ancestors 'none'`, but uses `script-src 'self'` so same-origin Vite bundles can execute. It also allows inline styles for Vite/runtime styling, `data:` and `blob:` images, `data:` fonts, exact Supabase HTTPS/WSS project origins, the exact `SAKER_ARENA_ORIGIN`, optional `SAKER_ARENA_REALTIME_ORIGIN`, `connect-src blob:` for Three/GLTF blob asset loads, and `worker-src 'self' blob:` for Arena workers and PWA behavior. Wildcard `connect-src` origins are intentionally not allowed.

The default Permissions-Policy denies Bluetooth everywhere. Arena routes override only that directive to `bluetooth=(self)` because Arena may need Web Bluetooth. Camera, microphone, and geolocation remain disabled. The Arena service worker should continue to be registered from `/arena/...`, which keeps its natural scope under `/arena/`.

Live header verification:

```bash
npm run verify:arena-headers
curl -I https://app.saker.fit/arena
curl -I https://app.saker.fit/arena/assets/<known asset>
```

The verification script discovers the current hashed `/arena/assets/...` URL from the live Arena HTML unless `ARENA_HEADER_ASSET_PATH` is set.

## Shared Web Auth

Arena and Builder share the current-browser Supabase session on `app.saker.fit` through the
standard `@supabase/ssr` browser cookie storage. Both deployments must use the same production
Supabase URL and anon key. The cookie is host-only for `app.saker.fit`; it is not configured for
`.saker.fit`, so `builder.saker.fit` is not part of this shared sign-in contract.

Arena may still create anonymous Supabase users for online guest mode. Builder and account routes
treat those anonymous users as signed out and require a real Saker account before loading or
publishing account-owned data. Signing out from either Arena or Builder uses local browser scope and
clears the shared web session for both surfaces in that browser.

## Notes

- Do not expose Supabase service-role keys to the browser. Keep `SUPABASE_SERVICE_ROLE_KEY` server-only and never add a `NEXT_PUBLIC_` prefix.
- This pass does not change Supabase RLS.
- Existing `https://saker.fit/builder` behavior is preserved; no redirect to `app.saker.fit/builder` is added here.
- `app.saker.fit/builder` is the authenticated app-host Builder surface with the global Saker rail; non-app hosts keep Builder full-screen.
