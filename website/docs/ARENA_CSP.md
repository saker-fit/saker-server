# Arena CSP

`saker_website` owns the security headers for proxied Arena routes:

- `/arena`
- `/arena/:path*`

Normal Next.js routes keep the nonce and `strict-dynamic` CSP. Arena gets a
route-specific policy because it is a proxied Vite app and its generated module
scripts do not carry the Next.js nonce.

## Policy Shape

Production Arena CSP:

```text
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:;
font-src 'self' data:;
connect-src 'self' blob: https://<supabase-project>.supabase.co wss://<supabase-project>.supabase.co https://<SAKER_ARENA_ORIGIN> [<SAKER_ARENA_REALTIME_ORIGIN>];
worker-src 'self' blob:;
manifest-src 'self';
media-src 'self' blob:;
object-src 'none';
base-uri 'self';
form-action 'self';
frame-ancestors 'none';
upgrade-insecure-requests
```

Rules:

- `blob:` is allowed in `connect-src` only for Arena routes.
- Supabase must be the exact `NEXT_PUBLIC_SUPABASE_URL` HTTPS origin plus the
  matching WSS origin.
- `SAKER_ARENA_ORIGIN` is included as an exact origin. If unset, the current
  fallback is `https://saker-connect.vercel.app`.
- `SAKER_ARENA_REALTIME_ORIGIN` is optional and included only when configured.
  Use the websocket origin, for example `wss://arena-realtime.saker.fit`.
- Wildcard `connect-src` origins are not allowed.
- Camera, microphone, and geolocation remain disabled.

Arena Permissions-Policy:

```text
camera=(), microphone=(), geolocation=(), bluetooth=(self)
```

The default app Permissions-Policy keeps `bluetooth=()`.

## Live Verification

```bash
npm run verify:arena-headers
curl -I https://app.saker.fit/arena
curl -I https://app.saker.fit/arena/assets/<known asset>
```

The verification script discovers the current hashed `/arena/assets/...` path
from the live HTML unless `ARENA_HEADER_ASSET_PATH` is provided. Set
`ARENA_HEADER_BASE_URL` to check a non-production deployment.

## Asset Loader Audit

`saker_connect` uses React Three Fiber and Drei GLTF loading through
`src/features/world/assets/loaders/useCspSafeGltf.ts`, and preloads world GLB
and GLTF assets from `src/features/world/assets/WorldAssetPreloader.tsx`.
Three's GLTF loader creates `Blob` object URLs for embedded image bufferViews
inside GLTF/GLB assets, then loads those object URLs. The live
`blob:https://app.saker.fit/...` fetches are therefore expected GLTF runtime
behavior, not avoidable external asset fetches.

Arena must keep `VITE_BASE_PATH=/arena/`. The service worker registration in
`saker_connect` uses `publicAssetUrl("sw.js")` with `scope: publicAssetUrl("")`,
so production registration stays under `/arena/`.
