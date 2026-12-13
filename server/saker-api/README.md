# Saker API

This isolated Node 24/Fastify service is the versioned Saker-owned server
boundary. It does not reuse the deprecated Python/Garmin backend.

The P5 packages expose discovery, instance, health, readiness, device
registration, push, pull, and full-resync snapshot routes. The caller-scoped
PostgREST adapter forwards each validated user's bearer token to the exact
owner-derived database RPC and never uses a service-role credential as the
runtime data path.

The default executable still selects `UnavailableSyncStore`; `/readyz` remains
`503` unless the PostgREST store is enabled explicitly and the database reports
the exact sync contract version. This keeps an incomplete or mismatched
deployment fail-closed.

Required configuration:

- `SAKER_INSTANCE_ID`: immutable canonical UUID for this server.
- `SAKER_CANONICAL_ORIGIN`: public HTTPS origin.
- `SAKER_API_BASE_URI`: public API v1 base URI.
- `SAKER_AUTH_ISSUER`: Supabase Auth issuer ending in `/auth/v1`.
- `SAKER_SUPABASE_PUBLISHABLE_KEY`: publishable project key (or legacy
  anon-role JWT) sent in the Supabase `apikey` header for Auth verification and
  PostgREST. Secret/service-role keys are rejected. This value is never used as
  the caller bearer token.
- `SAKER_ACCOUNT_SETUP_ENABLED`: defaults to `false`. Explicit `true` publishes
  the optional `account_setup_v1` descriptor on both public discovery routes.
  It requires bounded `SAKER_OPERATOR_NAME`, `SAKER_PRIVACY_NOTICE` and
  `SAKER_SUPPORT_CONTACT`. The descriptor includes only the public Auth client
  key and operator text; it supplies no user identity or official issuer trust.
  Existing discovery remains compatible when disabled. Clients must verify both
  documents and review the selected origin/operator before collecting credentials.
  The selected native email flow uses the exact `https://saker.fit/auth/selected`
  callback with its original state. GoTrue matches the query too: configure
  `GOTRUE_URI_ALLOW_LIST` with `https://saker.fit/auth/selected\?state=*`
  (a literal question mark and a variable state value). Keep the scheme, host
  and path exact; do not use a host or path wildcard. The client requires the
  single original state and PKCE code. Operators must configure email delivery.
  This optional metadata does not activate the client routing or sync canary.
- `SAKER_SYNC_STORE`: optional store selector. It defaults to `unavailable`;
  the only enabled value is `supabase_postgrest`.
- `SAKER_SYNC_CANARY_SUBJECTS`: comma-separated allowlist of 1 through 100
  unique canonical lowercase Supabase Auth subject UUIDs. It defaults to an
  empty allowlist, so all device registration, push, pull, and snapshot calls
  remain disabled until an account is selected deliberately. A valid but
  unlisted account receives a retryable `503` with a five-minute
  `Retry-After`, and the sync store is not called. Remove a subject and
  restart/redeploy the API to stop new sync requests for that account without
  changing its data.
- `SAKER_SUPABASE_REST_URL`: required only with
  `SAKER_SYNC_STORE=supabase_postgrest`; it must be the explicit HTTPS
  `/rest/v1` Data API URL on the same origin as `SAKER_AUTH_ISSUER`. Loopback
  HTTP is accepted only for disposable local verification and must use the same
  host and port.
- `SAKER_TRUST_PROXY_CIDRS`: comma-separated IP/CIDR allowlist for reverse
  proxies that can connect directly to the API process. The exact literal
  `none` ignores all forwarded client-address headers. That is the conservative
  initial Render setting: it prevents spoofed addresses from becoming trusted,
  but rate limits can collapse into a proxy-wide bucket. Do not admit a pilot
  account until the deployed ingress path and header ordering have been probed.
  A later per-client configuration must use verified exact proxy CIDRs and must
  not leave the API origin reachable outside that allowlist. Universal CIDRs
  are rejected.
- `SAKER_AUTH_AUDIENCE`: optional JWT audience, default `authenticated`.
- `SAKER_API_HOST` / `SAKER_API_PORT`: optional listener settings.
- `SAKER_LOG_LEVEL`: optional Pino level.

`SAKER_SYNC_STORE=unavailable` remains the global kill switch even when the
canary allowlist is populated. Enable the PostgREST store and canary subjects as
two separate deployment decisions; neither setting weakens the other.

Tokens, domain payloads, server records, database error detail/hints, health
data, GPS data, and free-form notes must never enter routine logs. The adapter
does not retry a push after an ambiguous transport outcome; a future client
coordinator safely retries the same durable operation ID and receives the
stored duplicate result.

`public.saker_sync_contract_version()` is the only anonymous sync RPC. It is a
data-free, immutable, security-invoker function returning integer `1` with an
empty search path and explicit ACL. Readiness accepts only that exact scalar;
wrong, missing, or unreachable contracts remain unavailable.

## Verification

From this directory, run the locked unit/build gate:

```powershell
pnpm install --frozen-lockfile
pnpm run verify
```

## Production container

The package-local `Dockerfile` builds a minimal production image from the
package directory. Both stages pin Node `24.19.0` and its exact multi-platform
image digest; the builder activates pnpm `11.19.0`, installs from the frozen
lockfile, compiles TypeScript, and prunes development dependencies before the
runtime stage copies only the manifest, production dependency tree, and
compiled output. The runtime process uses the unprivileged `node` account and
exposes the existing `/healthz` liveness route on port `3000` by default.

Build it with the package directory as the context:

```powershell
docker build --tag saker-api:local .
```

The image contains no deployment-specific configuration or credentials; only
the non-secret listener defaults are embedded. Supply every required `SAKER_*`
value at runtime through the deployment platform's secret/config facility.
Never bake an `.env` file into the image.

The repository-root `render.yaml` is the initial Saker Cloud deployment
definition. It selects a paid Starter service in Render's Ohio region, waits
for linked branch checks, assigns only the Saker-owned `api.saker.fit` custom
domain, disables the provider subdomain, uses `/healthz` for platform liveness,
and keeps `SAKER_SYNC_STORE=unavailable`. It intentionally omits
`SAKER_SYNC_CANARY_SUBJECTS`, so the executable admits no sync account. Values
marked `sync: false` must be supplied in the initial Blueprint creation flow.
The canonical instance origin is fixed to `https://saker.fit`, the API base is
fixed to `https://api.saker.fit/api/v1`, and the deployment runbook requires an
exact, non-redirecting `https://saker.fit/.well-known/saker` route before any
pilot admission.

When a local Docker engine is available, the disposable verification command
builds the image, checks its runtime metadata and file boundary, starts it with
synthetic fail-closed configuration, probes `/healthz`, waits for Docker's
health status, and removes the temporary container and image:

```powershell
pnpm run container:verify
```

The protected API workflow additionally starts a disposable local Supabase
Auth/Kong/PostgREST/PostgreSQL stack, replays the normalized migrations, creates
two temporary Auth users, and runs
`test/full-stack-integration.test.ts`. The test is skipped unless
`SAKER_API_FULL_STACK_ENABLED=true` and refuses non-loopback API/database URLs.
Its service-role key is used only by the test harness to create and delete the
temporary Auth users; normal API calls always use the users' real access
tokens. Do not point this harness at staging or production.

## Canonical synthetic publication composition

The owned `publication-client.mjs --disposable-synthetic` profile explicitly
composes the publication store into the package's canonical API. Both public
discovery documents advertise only complete available publication bundles.
The actual SDK consumes the discovered server descriptor unchanged and selects
its social graph protocol from that captured account's capabilities.

Ordinary package/API startup remains private-only. Only the positively owned
publication fixture supplies `SAKER_LOCAL_PUBLICATION_RUNTIME=disposable-synthetic-v1`
and a narrow, server-only `saker_publication_executor` credential. Startup refuses
incomplete configuration, non-loopback or split origins, ports outside the owned
range, proxy trust and enabled canaries. The credential never reaches Flutter,
public metadata, ordinary private sync or an operator-role grant. This mode does
not enable an operator store or federation delivery and is not a production
configuration. The fixture retains resource/identity/configuration attestation,
source freezing, restart verification and exact owned cleanup.

Capability names describe service availability. They grant no recipient access,
publication consent, authentication or operator permission. Missing/inconsistent
social bundles refuse the optional social graph while private account work stays
available. Canonical discovery evidence alone does not complete the app root,
operator UI, federation, signed-device or full two-server acceptance gates.

## Stable external consumers

See [API v1, scopes and the saker_website handoff](../../docs/architecture/EXTERNAL_API_V1.md).
`client/` is the private `@saker/api-client` package; `pnpm run verify` covers
its contracts and builds its distribution. Semantic reads require the additive
read migration and explicit `SAKER_SEMANTIC_READS_ENABLED=true`; default is false.
No production/staging deployment or OAuth issuance is activated by this package.
