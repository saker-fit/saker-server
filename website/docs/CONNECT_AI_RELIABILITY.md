# Connect AI reliability changes

These changes are a release candidate. They do not claim fresh production, ChatGPT,
multi-account or mobile acceptance. Keep the API on free hosting, retain bounded
timeouts, and use explicit retries after an idle cold start. No keepalive or paid
hosting is introduced.

## Authorization and request isolation

The dedicated provider, immutable identity/client binding, PKCE/state/nonce,
effective scope intersection, short-lived delegation, live backend grant,
owner-approved exact preview, revisions and idempotent results remain required.

On Vercel, only its deployment-controlled `x-vercel-forwarded-for` single-IP
header supplies the anonymous source key. Malformed/missing trusted headers fail
closed. Forwarding headers on another deployment are ignored; a different host
must supply a separately reviewed source adapter and edge abuse protection.
Vercel documents this header in its [request headers reference](https://vercel.com/docs/headers/request-headers).

Denied anonymous attempts receive their own 120/minute source allowance.
Valid credentials do not share that allowance, including clients behind the same
assistant egress or NAT. Verified owner/client requests are limited before the
backend grant read, with a 120/minute aggregate account budget, a separate
60/minute account/client allowance and 600/minute
authenticated capacity budget. Anonymous requests never consume authenticated
capacity. Rate-limit responses include Retry-After. This is application isolation,
not a replacement for the deployment's volumetric/CPU abuse protection.

Provider signature/claim failures remain 401. Provider JWKS network, timeout or
invalid-key-service failures return retryable 503 without challenging a valid
user to replace their identity. A one-use link that encounters an outage must be
restarted after waiting; an authorization code is never replayed.

Each linking flow has a separate secure host-only HttpOnly state cookie. A stale
callback expires only its own cookie and cannot clear a newer tab/client flow.

## Proposal delivery and effort

MCP returns a bounded preview summary, preview ID, expiry and review URL. Complete
before/after content is retained encrypted for the exact authenticated owner
review. This keeps ordinary multi-workout proposals and the 20-action limit usable
without increasing output caps or hiding partially returned data.

Set replacements explicitly provide both `target_rpe` and `target_rir`; one is
null, or both are null to clear effort. Review displays both fields. Release must
include the authoritative backend/client contract that supports RIR and exclusive
effort transitions. The AI must ask for missing goals, limitations, equipment and
schedule context, and disclose unsupported structured endurance edits.

The backend and Builder must reconcile current snapshots/materialized values;
these website MCP changes alone do not repair stale Builder hydration.

## Connection state and recovery

`CONNECT_AI_CONNECTION_ORIGIN` optionally selects the first-party UI/API/link
origin, planned as `https://app.saker.fit`. It defaults to `CONNECT_AI_ORIGIN`.
This reuses an existing app-host Saker session without widening cookie Domain or
transferring a session between hosts. The public MCP URL/resource, delegation
issuer/JWKS, external client IDs and API trust pins continue using the original
`CONNECT_AI_ORIGIN`, planned as `https://saker.fit`.

Rollout order: deploy the backward-compatible code; add the exact
`https://app.saker.fit/connect-ai/callback` URL to the existing **linking** Auth0
application; verify it, then set the optional origin and redeploy. Keep the exact
old `https://saker.fit/connect-ai/callback` entry for at least the ten-minute
outstanding-link window. Do not add wildcards or change ChatGPT's separate callback,
MCP resource/audience, public client ID or primary session cookies. New encrypted
link states pin their redirect URI. Legacy states without a pin resolve only to
the old site callback; each callback must match its saved URI and the same signed-in
primary owner. No production setting was changed by these source/test updates.

An existing Saker grant is **Access linked**, not proof of assistant operation.
Only a successful bounded read records the one-hour **Read verified** marker and
timestamp. The marker is informational, never cached authorization. Revoked,
missing or invalid bindings cannot gain access from it. A broken backend/Redis
binding displays **Needs repair**, with explicit disconnect/relink instructions.

Onboarding explains the separate Saker and AI email/password identities, exact
assistant setup and a safe profile read to verify the connection. Existing links
must be disconnected before changing consent. Expired assistant authorization
requires reauthorization there with the same identity, preserving the Saker link.
Free-host cold starts can still require waiting about a minute and retrying.
Disconnect cannot erase data previously delivered to an external assistant.

## Operational events

Structured `[connect-ai]` events contain only allowlisted event/outcome/tool names,
generated request UUID, bounded latency and HTTP status class. Tokens, owner/client
identities, input arguments, cursors and health/workout payloads are excluded.
Logging failures cannot change authorization or results.

Use existing hosting logs to inspect error/429 rates, latency, dependency failures
and preview/apply outcomes; set operational alert thresholds using supported free
controls. This change emits events but does not claim a hosted alert or restore
drill has been configured or completed.

## Confirmed account-deletion cleanup

The server-only cleanup helper has no public endpoint. It is called only after the
existing password/typed-DELETE-confirmed durable account-deletion request returns
canProceed. Its connection/preview manifest must be obtained from the
service-role-only backend function bound to that exact owner and in-progress
deletion request. Process manifest pages completely before declaring deletion
complete. The helper accepts bounded batches of exact IDs; it never scans the
Redis namespace. It iterates only the exact connection's content index using
bounded SSCAN batches, removing processed entries so interrupted retries progress.

Atomic Lua checks exact ownership, retires immutable identity and connection
records, and removes only that connection's known/indexed previews, approvals and
verification marker. Minimal tombstones retain hashes and a retired flag, without
raw owner UUID, client, permissions or health content. A stable ownership hash
allows another backend-verified deletion retry without permitting identity
rebinding. New content indexing and preview writes are atomic with live connection
checks, preventing a retired connection from recreating review content.

Failures leave account deletion incomplete for retry. Never fall back to deleting
unknown keys, reassigning identities or claiming all legacy records were removed
without a complete manifest. Legacy link/full-preview content already has bounded
TTL; legacy durable approvals require exact backend preview IDs. Independent
Auth0 identity deletion is not performed without its separate management authority.

## Required verification

A disposable exact-key Redis restore drill now exercises restored live owner
authorization, immutable ownership, retired-identity denial, the same saved approval
and absence of an old full applied preview. ES256 public-key overlap verifies the
old assertion while the runtime issues new-key assertions; a wrong AES key fails
closed. Duplicate-only apply recovery uses a deliberately synthetic durable SQL
receipt with the real website runtime/client. This does not claim a real SQL/hosted
cross-store restore or validate a provider's backup age, recovery loss or alert setup.

Focused regressions cover anonymous exhaustion/shared egress and owner isolation,
normal and maximum compound previews, transient provider failures, separate flow
cookies, truthful states, sanitized events, explicit RIR/RPE clearing, and exact
owner-scoped deletion/retry/non-reassignment using disposable Redis.

Before deployment, run the full protected test/type/build gates with the new
authoritative client pin. Then record actual ChatGPT reads, token expiry,
second-owner/client/read-only isolation, exact approval/apply/retry/revoke,
Builder/mobile readback, idle cold start, and backup/restore/rotation. Tests and
source changes do not substitute for those production acceptance gates.
