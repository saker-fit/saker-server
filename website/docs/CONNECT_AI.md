# Connect AI — implementation and activation

Status on 2026-10-04 UTC: **real MCP account-link/read/preview/approve/apply/revoke flow passed**; ChatGPT is linked and the owner reports that the regular-browser connection is working. Detailed ChatGPT tool-by-tool acceptance is not independently recorded. See the [live acceptance report](CONNECT_AI_ACCEPTANCE.md) for exact evidence and remaining gates.
Release source: PR #2.
Production is enabled after the approved credential import and configuration
checks. Do not label the product DONE until the live matrix below passes. Healthy
deployments and rejected anonymous requests do not establish account-level access.
The secure reliability candidate is tracked separately in
[the remediation record](SECURE_RELIABILITY_REMEDIATION_2026_10_04.md); it has not
replaced that hosted release until its coordinated rollout is recorded.

## Sign in with Saker (saker.fit as the authorization server)

Added November 7, 2026, behind `CONNECT_AI_AUTHORIZATION_SERVER=saker` (default
`auth0`). Design and rationale: sakerpro-android
`docs/architecture/CONNECT_AI_SAKER_SIGN_IN.md`. Supabase's OAuth 2.1 server was
evaluated and not used. Its tokens are full Saker sessions, which would also
reach Supabase Auth's own `/user` endpoint (email and password change).

**How a connection is made:**
1. The athlete adds `https://saker.fit/mcp` in ChatGPT, Claude or a local client.
   The protected-resource metadata names `https://saker.fit` as the authorization
   server.
2. The assistant registers at `POST /oauth/register`. Every redirect URI must
   belong to one assistant family, the same rule as `classifyRedirects`.
   Registration supports public clients (`none`) and confidential clients
   (`client_secret_basic`/`client_secret_post`). For confidential clients, only a
   SHA-256 of the secret is stored. Unused registrations expire after 30 days.
3. `GET /oauth/authorize` checks the following and then saves the request for 10
   minutes. It redirects to `/oauth/consent` on the connection origin.
   - the client and exact redirect URI;
   - S256 PKCE;
   - a single value per parameter;
   - an optional `resource` equal to the MCP URL.

   Unknown clients and redirects get an error page, never a redirect.
4. The consent page uses the athlete's normal Saker session (sign-in via
   `/login?next=`). It offers the same permission choices as before: training
   reads always, then device health and each write scope as opt-ins.
5. Approving checks the email-ownership gate and then does the following:
   1. creates a fresh backend grant with the athlete's own session (`POST /api/v1/ai/connections`);
   2. revokes any earlier live connection of the same account and client;
   3. binds the new connection (`authority: "saker"`);
   4. redirects to the assistant with a single-use 10-minute code, plus `state`
      and `iss`.

   Denying redirects with `access_denied`.
6. `POST /oauth/token` redeems the code (PKCE checked) and refreshes tokens.
   - The access token (`sk_at_`) and refresh token (`sk_rt_`) are opaque random
     values. Redis keys hold only their SHA-256, and values are AES-GCM sealed.
   - Access tokens last 1 hour. Refresh tokens rotate on every use and last 30
     days idle.
   - A narrower `scope` on refresh is allowed; a wider one is refused.
   - Presenting a rotated-out refresh token ends the whole token family.
7. On /mcp, a saker.fit token is checked before the Auth0 path.
   - The live connection must be saker-issued and bound to the same client.
   - The usual 55-second delegation assertion, `/me` check and scope intersection
     follow, unchanged.
8. The athlete can end access in these ways:
   - Disconnect on /connect-ai: revokes the backend grant, and `store.revoke` also
     deletes the token grant key, so every token stops at once.
   - `POST /oauth/revoke` (RFC 7009): ends a refresh token's family.
   - Account deletion: the confirmed deletion manifest also deletes the grant key.

   A connection whose assistant never redeemed its code is retired on the next
   /connect-ai load.

With `saker` set, /connect-ai shows only the setup instructions and the connections
list with Disconnect. The Auth0 link step is refused, and the Auth0 settings become
optional: when present, they keep already-linked Auth0 connectors working until
retirement. Retirement steps are in the design note.

Exempt `/oauth/*` and `/.well-known/oauth-*` from deployment protection, as for
/mcp. Keep query strings on `/oauth/authorize` and `/oauth/consent` out of log
drains.

## Paste-one-URL setup with Auth0 (legacy until retired)

Added November 2026. ChatGPT, Claude (claude.ai, Desktop, mobile) and local MCP
clients such as Claude Code connect by pasting `https://saker.fit/mcp`; nobody
copies an OAuth client ID. The fixed `CONNECT_AI_CLIENTS_JSON` allowlist keeps
working unchanged alongside it.

**How a connection is made:**
1. On /connect-ai the athlete picks ChatGPT, Claude or Other MCP client and chooses
   permissions. Training reads are on; device health is a separate read; every
   write scope is off until ticked. They then link Saker. This is the existing
   fresh Auth0 login with one-use state. It creates the backend grant and a
   *pending* connection bound to (Auth0 identity, `pending:<family>`) for 30 minutes.
2. The athlete pastes the URL into the assistant. The assistant reads the
   protected-resource metadata, registers itself at Auth0 (`/oidc/register`) and
   signs in with the same AI identity.
3. Its first verified token reaches /mcp. The client ID is not on the static list,
   so the website looks it up with the Auth0 Management API (`read:clients`). The
   decision is cached in Redis for 5 minutes, or 1 minute for a rejection. The
   client is accepted only when **every** registered redirect URI belongs to one
   family:
   - `chatgpt.com` or `chat.openai.com` (HTTPS, default port);
   - `claude.ai` or `claude.com` (HTTPS, default port);
   - `localhost`, `127.0.0.1` or `[::1]` (loopback, any port), for desktop and CLI
     clients.

   First-party, machine-to-machine, unknown-host and mixed-host clients are
   rejected with 401.
4. One atomic Redis script lets that client claim the pending link for the same
   identity and family. The connection's client ID becomes the verified client ID
   for good. The registered display name and redirect host are saved for the
   connection list and review pages. From then on it is exactly the original model:
   - immutable (identity, client) binding;
   - live /me grant check on every request;
   - signed `approved_preview_id` for applies.

   A second registration of the same assistant needs a new link, for example after
   removing and re-adding the connector. Tokens issued before the link, expired or
   revoked links, other identities and other families never claim.

A Management API outage on an uncached client is a 503 with Retry-After, never a
401, so assistants retry instead of discarding the sign-in. Each identity may force
at most 60 uncached lookups a minute. The Management credential stays in server
memory only.

**Discovery:**
- `/.well-known/oauth-protected-resource/mcp` (and the origin-level
  `/.well-known/oauth-protected-resource`) lists the Auth0 issuer, every read and
  write scope, and `/connect-ai` as documentation.
- `/.well-known/oauth-authorization-server` mirrors the Auth0 issuer's endpoints,
  including `registration_endpoint`. It serves MCP clients that look for the
  authorization server on the MCP origin.
- Current clients read Auth0's own discovery, which includes
  `registration_endpoint` once DCR is on.

### Owner steps: Auth0

Do these in the dedicated tenant (`dev-fgvxv84ruj4bhr25`). Dashboard labels move
between Auth0 releases; the setting names below are the stable part.

1. **Enable Dynamic Client Registration.** Settings → Advanced → turn on
   *Dynamic Client Registration (DCR)*. Registered clients are created as
   third-party applications.
2. **Third-party login.** Keep the email/password database connection promoted to
   *domain level* (already done for MCP Inspector), so dynamically registered
   applications can use it. Do not promote Google or any social connection.
3. **Resource Parameter Compatibility Profile.** Settings → Advanced → keep it on
   (it already is). Assistants send `resource=https://saker.fit/mcp`.
4. **API permissions.** APIs → `https://saker.fit/mcp` → Permissions. Add
   `health:read`, `weight:write`, `nutrition:write`, `workouts:write` and
   `recovery:write` next to the existing seven. Keep RS256 and an access-token
   lifetime of at most 3600 seconds.
5. **Third-party access to the API.** Dynamically registered applications cannot
   be given per-application grants in advance. If the API has an *Application
   Access* (third-party or user-delegated access) policy, set user access to allow
   all applications. The website's redirect-host check and the link claim are the
   gate, and Auth0 still shows its consent screen.
6. **Management API application.** Applications → Create Application → *Machine to
   Machine*, named `Saker MCP client lookup`. Authorize it for the *Auth0
   Management API* with only the `read:clients` permission. Note its client ID and
   secret. Also note the tenant's canonical domain,
   `dev-fgvxv84ruj4bhr25.<region>.auth0.com` (not a custom domain).
7. **Optional, recommended: refresh tokens.** On the API, enable *Allow Offline
   Access*, and keep rotation with reuse detection and finite expiry. Without it,
   assistants ask the athlete to sign in again every hour.
8. Keep the `require-verified-email` Action deployed. It already applies to every
   token for the MCP resource, including dynamically registered clients.

### Owner steps: Vercel

Project `saker-website`, Production (and Preview for a staging tenant):

| Variable | Value |
| --- | --- |
| CONNECT_AI_AUTH0_MANAGEMENT_DOMAIN | Canonical tenant host, no scheme or slash, e.g. `dev-fgvxv84ruj4bhr25.us.auth0.com` |
| CONNECT_AI_AUTH0_MANAGEMENT_CLIENT_ID | The `Saker MCP client lookup` client ID |
| CONNECT_AI_AUTH0_MANAGEMENT_CLIENT_SECRET | Its client secret (mark Sensitive) |

Set all three or none; a partial set fails configuration closed (503). Keep
`CONNECT_AI_CLIENTS_JSON` as it is so existing ChatGPT links keep working. It may
be `[]` once every athlete uses paste-a-URL. Redeploy after saving.

**Verify:**
1. `curl https://saker.fit/.well-known/oauth-authorization-server` shows
   `registration_endpoint`.
2. Link Claude on /connect-ai, add the custom connector on claude.ai and ask it
   to read your profile.
3. The page should reach *Test read passed*.

### Tools and scopes from the shared contract

Tool names, titles, descriptions and input schemas come from
`assistantToolsFor('mcp')` in the vendored client (contract
`contracts/saker-api/v1/ai-assistant-tools.json`). The server instructions are the
contract's `instructions`.

A tool is offered only when:
- discovery advertises its capability (`get_today_summary` also needs each read it
  composes);
- the effective grant (token scope ∩ saved consent ∩ live backend grant) holds its
  scopes;
- for preview and apply tools, the website wires its approval hooks.

`lib/mcp/contract-api.ts` serves the reads the vendored client has no typed method
for yet (context, food log, water, fasting, routines, programs, device health) and
the generic changeset API. It uses the verified discovery base, the same bounds and
the API error envelope. Replace it with typed client methods when the reads and
changeset packages ship them.

**Changesets:**
- `propose_changes` calls `POST /api/v1/changes/preview`. Scopes are checked per
  change domain before any network call; a missing domain is a 403 scope challenge.
- The full before/after preview is stored encrypted for at most 15 minutes. The
  assistant gets only a summary, the change list and the review URL.
- The review page renders each change's domain, command and before/after.
  Approval needs every domain scope in both the saved consent and the live grant.
- `apply_changes` sends only `preview_id` to `POST /api/v1/changes/apply`, with the
  signed `approved_preview_id` exactly like plan apply. It returns identifiers only.
  A 409 `change_conflict` names the conflicting change index.

The consent screen offers device health only when discovery has `health_read_v1`,
and the non-planner write scopes only with `changes_v1`. The backend rollout order
therefore does not matter.

## Website assistant (bring your own key)

`/assistant` is the in-site alternative to connecting ChatGPT or Claude. The athlete
pastes an OpenAI, Anthropic or Gemini key under Settings › AI assistant, or (behind a
flag) uses Saker Pro's built-in AI; see the subsection below.
- **The key stays in the browser:** localStorage when "Remember on this device" is on,
  otherwise sessionStorage. Model calls go browser → provider directly, and the
  document CSP admits exactly those three API origins in `connect-src`, plus the Saker
  API for Saker Pro.
- **Models get only `assistantToolsFor("chat")`** (read and preview). They run through
  `/api/assistant/tools`, which is same-origin and fetch-metadata checked, validates
  input against the contract schemas and gates tools on discovery capabilities. It
  calls the Saker API with the first-party session token from `firstParty()`.
- **First-party apply has no server-side approval gate,** so the route applies only
  through its separate `apply` action, which only an approval card's Approve tap sends.
- **It reuses this runtime:** `getRuntime()` for the pinned API origin and the Redis rate
  limit (`assistant:<owner>`, 60 per minute). Without `CONNECT_AI_ENABLED`, the page
  says the assistant is unavailable.
- **API failures and Render cold starts return 503 `waking`.** The browser retries
  after 3, 6, 10 and 15 seconds and shows a waking state.

### Saker Pro built-in AI (behind `NEXT_PUBLIC_SAKER_PRO_ENABLED`)

As of 2026-11-15. ADR-0009 in sakerpro-android; server route in sakerpro-android PR #149
(`server/saker-api/src/hosted-ai.ts`, `docs/release/HOSTED_AI_RUNBOOK.md`).

- **Off by default.** Only `NEXT_PUBLIC_SAKER_PRO_ENABLED=true` (build time) adds the
  "Saker Pro (built-in)" provider to Settings › AI assistant. With the flag off, a stored
  Saker Pro choice reads as "nothing set" and no Saker Pro text renders.
- **No key, no proxy.** `lib/assistant/providers/saker.ts` calls
  `POST https://api.saker.fit/v1/ai/messages` straight from the browser with
  `Authorization: Bearer <Supabase access token>`, read with `getSession()` from the
  site's own `@supabase/ssr` cookies (they are not HttpOnly). It sends only
  `authorization` and `content-type`, and the Anthropic body from
  `anthropicMessagesBody` (no `stream`, `temperature` or `metadata`). The route is
  non-streaming, so the reply appears in one piece. `connect-src` admits
  `https://api.saker.fit`; the route's CORS admits `https://saker.fit` and
  `https://app.saker.fit` only, so it does not work from preview deployments or localhost.
- **Models:** Claude Haiku 5.5 (default) or Claude Sonnet 5.5. On 429
  `allowance_sonnet_exhausted` the same request is retried once on Haiku, with a notice,
  and later requests go straight to Haiku for up to a day.
- **Errors** map to fixed messages (`SAKER_PRO_MESSAGES`); the server's text is never shown.
  402 `pro_required` shows "Saker Pro is available in the Saker app" with the store links
  from `lib/app-download.ts`. There is no web checkout.
- **Allowance:** the chat header shows the percent used from `Saker-AI-Allowance` (and
  `GET /v1/ai/allowance` on load); Settings has "Check allowance".
- **Consent** names Saker and Anthropic, and is asked again when switching provider.

## Authoritative contract

All semantic data access uses the unmodified official @saker/api-client at backend
d9f258c68421dc3a247a8229f96a1a522e807466 (branch `claude/ai-foundation`, PR saker-fit/saker-server#100; it adds the assistant tool contract to the 2c25a4d client).
CONNECT_AI_BACKEND.md
is authoritative. Also retain accepted ADR-0002 immutable account binding and the
existing EXTERNAL_API_V1 read contract.

The earlier hosted acceptance used the previous contract. This candidate adds
explicit exclusive RPE/RIR support and requires the coordinated backend/database
release described in [the remediation record](SECURE_RELIABILITY_REMEDIATION_2026_10_04.md).

The MCP integration implements no planner mutation engine, database patches, fitness-table
queries, sync client, Storage access, primary OAuth issuance, or developer portal.

## User experience and architecture

1. Open /connect-ai from the public header or platform navigation.
2. Sign in to Saker. Choose the configured assistant. Read access is the default;
   Builder write access is a separate checkbox.
3. Confirm the external identity through the dedicated Auth0 tenant, using a
   first-party linking application with code + S256 PKCE, one-use state, nonce and
   a fresh login. The same authenticated Saker account must finish the callback.
4. The website calls POST /api/v1/ai/connections using its first-party session.
   Only the backend-generated UUIDv4 connection becomes the delegation subject.
5. An atomic Redis record permanently binds (external issuer, external subject)
   to that Saker UUID. A separate binding per external client resolves the current
   connection. Email, phone and username never enter the mapping. Retired subjects
   and identity ownership are retained; another Saker account cannot claim them.
6. Add the MCP address in ChatGPT or the configured compatible client and log in
   with the same external identity. The provider owns OAuth discovery, consent,
   client authentication, access tokens and refresh rotation. This website is an
   OAuth resource server, not an authorization server.
7. Every MCP request verifies RS256 signature, exact issuer/resource audience,
   lifetime, issued-at, subject, allowed client and live local connection. It
   signs an independent ES256 assertion and calls delegated /me to check the
   backend's live grant, owner and instance. Permissions are the intersection of
   provider scope, saved consent and backend grant. No positive grant cache.
8. Preview calls the backend contract, stores its immutable result encrypted for
   at most 15 minutes, and returns a Saker review URL.
9. The signed-in owner reviews before/after data and explicitly approves that
   exact preview on Saker. A same-origin POST verifies ownership, live write
   permission and expiry. The AI cannot create an approval record.
10. Apply accepts only preview_id. The trusted backend reads the approval record
    before signing approved_preview_id. The Saker API owns atomicity, lifecycle
    validation, revisions, conflicts, durable retry receipts and synchronization.
11. Disconnect awaits owner-scoped API revocation, then closes the local record.
    After the API confirms revocation, all subsequent operations deny even if a
    local cleanup request fails. Revoked backend records reconcile local cleanup.
    A new permission set requires disconnect, fresh consent and a new subject.
    API DELETE requests have no body or JSON Content-Type; otherwise the API
    rejects them before reaching the revocation handler.

Normal Saker credentials stay on the first-party route. External tokens never go
to Saker API; Saker assertions never go to an AI client. Supabase Auth/Data
API/Storage must never trust either external provider or delegation keys.

An expired or already consumed account-link request directs the owner to start a
fresh sign-in within 10 minutes. A failed connection-list request displays an
explicit retry control, preserves the sign-in outcome, and does not claim there
are no connections. Retry is user initiated; no background keepalive or extended
authentication lifetime is used to mask free-host cold starts.

## Tools, permissions and bounds

The table below is the original eight-read and plan set. The full tool list now comes from the shared contract (see Tools and scopes from the shared contract above); these bounds still apply to every tool.

| Tool | Permissions | Behavior |
| --- | --- | --- |
| get_my_profile | profile:read | Account/instance/effective permissions |
| get_today_summary | All five data read scopes | Timezone-correct bounded composition |
| get_weight_history | weight:read | Metric history, opaque pagination |
| get_nutrition_summary | nutrition:read | Backend aggregate |
| list_workouts / get_workout | workouts:read | Summaries and detailed exercises/sets |
| get_training_plan | planner:read | Current scheduled plan |
| get_recovery_summary | recovery:read | Bounded history and page summary |
| get_planned_workout | planner:read | Exact editable aggregate and version |
| find_plan_exercises | planner:read | Existing source IDs, at most 20 matches |
| preview_training_plan_changes | planner:read + planner:write | Backend validates/saves preview |
| apply_training_plan_changes | planner:write + stored owner approval | Applies exact saved preview |

Two supporting read tools provide exact revisions and exercise source IDs; no
other mutation permissions are exposed. Preview is non-read-only because it saves
a proposal, non-destructive and idempotent by request ID. Apply is non-read-only,
destructive and idempotent by preview ID. All tools are closed-world. Per-tool
OAuth metadata and HTTP challenges expose exact required scopes.

Keep UUIDv7 IDs for new planned records, existing IDs for existing exercises/sets,
metric units, and exact expected_version. Exercise replacements are complete lists.
A 409 or 410 requires a fresh read/preview/approval; no automatic rebasing.
Ambiguous failures retry the same identifiers. Applied receipts survive preview
expiry; approval records contain only owner/connection/preview IDs and stay durable.

Existing read limits remain: 93-day windows; 25 items by default, maximum 50;
4 KiB read arguments; 48 KiB encoded tool result; 256 KiB upstream response;
15-second total MCP request and 5-second API requests. Writes allow 66 KiB arguments
inside a 72 KiB HTTP envelope; the API independently limits actions to 20 and
65,536 JSONB bytes. Oversized results fail rather than silently truncate.
A large exercise replacement must be reduced to smaller independently reviewable
proposals; oversized workout details cannot be partially retrieved.

Redis supplies an atomic shared 600/minute ingress and 60/minute account/client
limiter. Failures deny closed. Configure hosting ingress limits as well.
Application logs contain no tokens, authorization codes, identity, arguments,
private payloads or upstream exception bodies.

## Exact hosted configuration boundary

Hosted setup verified October 4, 2026 UTC:

- Auth0 tenant `dev-fgvxv84ruj4bhr25` and the `https://saker.fit/mcp` API are
  configured with RS256, 3600-second access tokens, seven explicit permissions,
  per-application consent and no machine access. Resource-parameter compatibility
  is enabled. The first-party linking client and third-party MCP Inspector client
  are registered with exact callbacks and authorization-code flow. The database
  login connection is now saved at domain level after explicit owner approval.
  The Account Link and MCP Inspector applications both show connection access.
  A real signed-in Saker owner completed fresh Google identity linking on
  October 4 at approximately 16:49 UTC. Saker displayed the connected MCP
  Inspector grant with all seven consented permissions. An earlier sign-in
  exceeded the 10-minute one-use link lifetime and was rejected; a fresh flow
  succeeded. This proves account linking, not MCP token or data acceptance.
  The owner selected normal email/password sign-in instead of production Google
  setup. Google is now disabled for the Saker Account Link application and was
  never promoted for third-party MCP login. The existing database connection is
  enabled for both linking and Inspector; no Google Cloud setup is required.
  The old Google grant was revoked. Fresh owner-authenticated password linking
  and external authorization-code + S256 login succeeded at 18:07–18:08 UTC.
  Identities were not merged by email. The official MCP SDK client completed all
  eight reads and an explicitly approved plan edit; the same credential was
  rejected with HTTP 401 after disconnect. The acceptance connection is revoked.
  ChatGPT's custom MCP dialog in the automated browser cannot load its callback.
  The owner obtained the exact URL in their regular browser:
  `https://chatgpt.com/connector_platform_oauth_redirect`. A distinct strict
  third-party native/public client, `tpc_9EeSc4uBxrmybJLGkAVhYX`, is registered
  as Saker ChatGPT with that callback, authorization code only and no refresh
  or machine grant. At 19:23 UTC its seven explicit Saker user-delegated
  permissions were saved; future permissions are not automatically granted.
  Machine access remains off, management API access is 0/273, database login is
  enabled and Google login is disabled. The production client allowlist is saved
  with ChatGPT plus Inspector for the next deployment. ChatGPT OAuth and tool
  execution remain untested. No callback was guessed or Inspector identity reused.
- A dedicated free Upstash Redis database, `saker-connect-ai`, is connected to
  Vercel **Production only**, with eviction disabled and one primary region (iad1).
  Backup/recovery acceptance is pending. Vercel injects the REST credential pair
  under `CONNECT_AI_KV_REST_API_URL` / `CONNECT_AI_KV_REST_API_TOKEN`.
- Vercel now has the Auth0 linking secret, delegation signing key and independent
  encryption key as production secrets, plus endpoint/issuer pins and the
  client allowlist. `CONNECT_AI_ENABLED=true` is deployed in Production only.
- Render free service `saker-cloud-api` (`srv-db0kugbncjis739vjesg`, Ohio)
  deployed backend `a87ee15f05d30582782f33edda62eb0fac37b14f` successfully
  ([Render deploy](https://dashboard.render.com/web/srv-db0kugbncjis739vjesg/deploys/dep-db16ks2d0e5s73ec20ig)).
  The deployment is Live. `/healthz` and `/readyz` return 200. The
  `supabase_postgrest` store, semantic reads, planner writes and delegation are on.
  Sync canary subjects remain empty; no mobile sync cohort is admitted.
  Immutable instance UUID: `1560006f-fa87-4f53-9a96-4a86d0682287`.
  Auto-deploy waits for CI. No paid Render plan was approved.
- `api.saker.fit` has the Porkbun CNAME `api` → `saker-cloud-api.onrender.com`.
  Render confirms domain verification and an issued TLS certificate. A verified
  HTTPS request to `https://api.saker.fit/healthz` returns 200 with `status:ok`.
  The alternate Render subdomain is disabled.
- Supabase production now records all **17** migrations. On October 4, the CLI
  applied all 11 unmodified forward migrations through `20260928012658` from the
  verified six-entry baseline at backend `a87ee15`. The release owner explicitly
  accepted existing daily backups and up to 24 hours of recovery loss before the
  update. Seven physical backup points were visible, September 27–October 3;
  the latest (October 3 at 05:28:22 UTC) was within 24 hours at preflight. A
  schema-only export remains in an ignored local file. Post-deployment catalog
  checks passed **47/47**, DB-02 security checks **15/15**, and sync marker is 4.
  Security advisors changed from 178 to 191: five informational private tables
  without client RLS policies and eight expected authenticated first-party
  security-definer RPC warnings. No privilege was widened to suppress findings.
  Separate Storage backup/restore-drill acceptance remains an upstream gap.
- The restricted `saker_semantic` login is provisioned. A real session-pooler
  connection passes the backend's startup privilege check with full certificate
  validation. The actual project host is `aws-1-us-east-2.pooler.supabase.com:5432`,
  copied from Supabase's Connect dialog. The official Supabase Root 2021 CA is
  required and is installed at `/etc/secrets/prod-ca-2021.crt` through
  `NODE_EXTRA_CA_CERTS`. The restricted credential is saved in Render after
  explicit owner approval; it is never sent to MCP clients.
- The API needs the included IPv4 **session** pooler on Render. The original
  direct-connection validator rejected Supabase's project-qualified wire username.
  Backend PR #65 passed
  all four protected checks and merged as `a87ee15f05d30582782f33edda62eb0fac37b14f`.
  It adds only pinned session-pooler transport support and preserves live restricted-role
  verification. All exact-main checks passed, including API CI,
  database CI
  and Flutter CI.
  The resulting Render auto-deploy is Live. Restricted database transport now passes;
  the real SDK client acceptance is recorded below. ChatGPT acceptance remains open.

[Render Free](https://render.com/docs/free) sleeps after 15 idle minutes and can
need about a minute to wake. The bounded MCP/API timeouts remain unchanged, so a
cold first request can fail and need a retry. Free hosting is suitable for initial
acceptance; it does not establish always-on production availability. Do not add a
paid plan or an artificial keep-alive to conceal this limitation.

The website serves /.well-known/saker directly, using the official client to
validate the API host's public discovery and /api/v1/instance documents against
all configured pins. It forwards no caller credentials, rejects redirects and
oversized/mismatched metadata, and returns 503 until configured. No separate
manual Vercel discovery rewrite is needed.

Website PR #2 supplied the implementation. Live acceptance used protected main
`cf0b6b5c8267476f47e82a8ddb4cb8923c42345d` (PR #7),
including expired-link recovery and bodyless revocation fixes. Its
Vercel production deployment
is Ready, and exact-main quality CI passed. The public [Connect AI page](https://saker.fit/connect-ai) renders the
Saker sign-in link and preserves `/connect-ai` as the return destination.
Live checks after activation on October 4:

- API health/readiness and both public discovery documents return 200 with the
  configured instance/origin/issuer and semantic plan-change capabilities.
- Website OAuth resource metadata returns 200 with the exact MCP resource,
  Auth0 issuer, header bearer method and seven scopes.
- Delegation JWKS returns one public key with no private `d` member.
- Anonymous API `/api/v1/me`, website connection-status GET and MCP POST return
  401. MCP supplies its protected-resource metadata challenge.

The Vercel preview remains protected by Vercel login and is not the OAuth/MCP
acceptance domain. Real password-account linking, eight live reads, approved
notes-only plan apply, duplicate retry, semantic readback, visible Saker Calendar
verification and old-token rejection now pass. The external SDK client received
only its Auth0 MCP access token. Native/mobile Builder synchronization, live
second-account/client isolation, and ChatGPT setup are not claimed by this run.

### 1. Deploy the accepted Saker API/database release

Use the upstream release procedure and pinned handoff, including its full migration
lineage; do not apply just two files to an unverified older schema.

- Confirm the two Connect AI migrations are included:
  20260928003345_connect_ai_planner and 20260928012658_connect_ai_preview_retention.
- Enable existing semantic reads and SAKER_PLANNER_WRITES_ENABLED=true.
- Set SAKER_DELEGATION_ENABLED=true.
- Set SAKER_DELEGATION_ISSUER=https://saker.fit/connect-ai.
- Set SAKER_DELEGATION_JWKS_URL=https://saker.fit/.well-known/saker-delegation-jwks.
- Set SAKER_SEMANTIC_DATABASE_URL to the restricted saker_semantic login over
  verified TLS, exactly as upstream specifies. Never use postgres/service-role.
- Download the CA from the project Database Settings, install it as the Render
  file `/etc/secrets/prod-ca-2021.crt`, and set `NODE_EXTRA_CA_CERTS` to that path.
  Keep certificate/hostname verification enabled; copy the exact session-pooler
  hostname from Connect rather than inferring its cluster index.
- Supply the actual canonical discovery origin, API base URI, immutable instance
  UUID and primary auth issuer for the website pins below. Do not guess them.
- Verify planner_changes_v1 plus all semantic read capabilities.

### 2. Configure Auth0 (dedicated tenant; primary Supabase OAuth remains off)

Use Auth0 Universal Login and the same stable public subject namespace for the
linking application and MCP clients. Do not enable email-based account merging.

- Register a custom API with identifier https://saker.fit/mcp and RS256 signing.
  Access-token lifetime must be no more than 3600 seconds.
- Define profile:read, weight:read, nutrition:read, workouts:read,
  planner:read, recovery:read and health:read, plus the write scopes
  planner:write, workouts:write, nutrition:write, weight:write and recovery:write.
- Enable Settings → Advanced → Resource Parameter Compatibility Profile so RFC
  8707 resource requests become the correct access-token audience.
- Create a regular web application for Saker account linking. Use only
  https://saker.fit/connect-ai/callback as its callback. Enable code flow and
  S256 PKCE, client_secret_post, openid and fresh authentication. Its client ID
  must be distinct from every MCP client ID.
- Preconfigure one third-party application for ChatGPT and one for an acceptance
  client such as MCP Inspector. Require authorization code + S256, exact redirects,
  explicit consent and a grant to the custom API/scopes only. Do not enable
  password/implicit/client-credentials grants. If refresh is enabled, require
  rotation, reuse detection and finite absolute/idle expiry.
- Copy ChatGPT's **exact** redirect URI from its MCP connection management page
  into Auth0. Do not invent a callback ID or use a wildcard. Supply its configured
  OAuth client ID (and secret if a confidential client is used) in ChatGPT.
  Inspector uses its own registered callback/client. Pre-registered clients keep
  working; new connections normally use dynamic registration instead (see
  Paste-one-URL setup above).
- Put the actual verified access-token azp/client_id values in
  CONNECT_AI_CLIENTS_JSON. Do not use display names or a client ID from another
  Auth0 tenant. External user tokens must contain sub, iat, exp, scope and the
  client identity; machine identities are rejected.

[Auth0 third-party security controls](https://auth0.com/docs/get-started/applications/third-party-applications/security-controls)
document PKCE, grants and refresh restrictions.
[OpenAI authentication guidance](https://developers.openai.com/plugins/build/auth)
supports predefined clients and describes the exact callback shown per connection.
[Current ChatGPT setup](https://developers.openai.com/plugins/deploy/connect-chatgpt)
is account/workspace dependent. The signed-in Pro account exposes the custom MCP
dialog, but callback/discovery loading fails in the automated browser. The owner
provided its actual callback from a regular browser; see the remaining setup state above.

### 3. Provision durable connection storage

Create a dedicated Upstash Redis database with eviction **disabled**, durable
storage/backups and a single authoritative region; use its primary REST endpoint,
not an eventually consistent read replica. The long-lived identity tombstones,
connection records and approvals must never be used as an evicting cache.
Preview payloads are AES-256-GCM encrypted with a 15-minute maximum TTL.
Only the website receives the REST credential. No fitness source data is stored
here beyond these temporary reviewed previews. Never enable request-body logging.

### 4. Configure Vercel server environment

Use the existing saker-website project. Keep CONNECT_AI_ENABLED=false until all
pins and credentials are supplied; missing/malformed configuration closes MCP and
discovery with 503 and the page honestly displays setup status. Use a staging
domain/tenant/storage/key set for acceptance before production. Replace every
saker.fit URL consistently when using staging.

| Variable | Value/source |
| --- | --- |
| CONNECT_AI_ENABLED | true after configuration, false to fail closed |
| CONNECT_AI_ORIGIN | https://saker.fit |
| CONNECT_AI_CONNECTION_ORIGIN | https://app.saker.fit after its linking callback is allowed; otherwise the MCP origin |
| CONNECT_AI_REQUIRE_VERIFIED_EMAIL | true after the reviewed Auth0 Action and signed-claim pilot pass |
| SAKER_API_ORIGIN | Canonical discovery origin from deployed API |
| SAKER_API_BASE_URI | Exact canonical API base ending /api/v1 |
| SAKER_API_INSTANCE_ID | Immutable deployed instance UUID |
| SAKER_PRIMARY_AUTH_ISSUER | Existing primary issuer from trusted API configuration |
| CONNECT_AI_AUTHORIZATION_SERVER | `saker` (saker.fit issues assistant tokens after a Saker sign-in) or `auth0` (default, legacy) |
| CONNECT_AI_OAUTH_ISSUER | Exact Auth0 issuer, with trailing slash. Required for `auth0`; optional for `saker` (all three Auth0 values or none) |
| CONNECT_AI_LINK_CLIENT_ID | Regular web linking application ID (Auth0 only) |
| CONNECT_AI_LINK_CLIENT_SECRET | Its server-only secret (Auth0 only) |
| CONNECT_AI_CLIENTS_JSON | [{"id":"ACTUAL_CHATGPT_CLIENT_ID","name":"ChatGPT"},{"id":"ACTUAL_INSPECTOR_CLIENT_ID","name":"MCP Inspector"}]; may be [] when dynamic registration is configured |
| CONNECT_AI_AUTH0_MANAGEMENT_DOMAIN, _CLIENT_ID, _CLIENT_SECRET | Optional, all or none: enables dynamic client registration (see Paste-one-URL setup) |
| CONNECT_AI_KV_REST_API_URL | Vercel Upstash integration's primary HTTPS REST endpoint |
| CONNECT_AI_KV_REST_API_TOKEN | Its server-only read/write REST credential |
| CONNECT_AI_REDIS_URL / CONNECT_AI_REDIS_TOKEN | Alternative complete REST pair for manually configured storage |
| CONNECT_AI_SIGNING_JWK | Private EC P-256 JWK with a URL-safe kid |
| CONNECT_AI_ENCRYPTION_KEY | Independent 32-byte key encoded as 64 lowercase hex characters |
| CONNECT_AI_PREVIOUS_PUBLIC_JWKS_JSON | Optional rotation overlap public keys; no private d |

The integration also supplies a `rediss://` CONNECT_AI_REDIS_URL and a read-only
REST token. Neither is suitable for the connection store. If either marketplace
REST variable exists, the complete marketplace REST pair is required; configuration
fails closed instead of mixing credentials or falling back to a read-only token.

Keep the existing NEXT_PUBLIC_SUPABASE_URL/ANON_KEY settings for first-party
website sign-in. The existing server-only SUPABASE_SERVICE_ROLE_KEY is also required
for verified email ownership recording and account deletion. Verify its trusted
server configuration without copying it into client variables, artifacts, or the
MCP runtime. Semantic reads/writes and AI grant management continue to use the
verified primary/delegated credentials and restricted API role, never service-role
data access. Proof recording accepts only the successful provider redemption result.
Generate independent server keys locally with node scripts/connect-ai-generate-keys.mjs;
it writes an ignored file and never prints secret values. Preserve the encryption
key across deployments. For signing-key rotation, serve old public keys alongside
the new key for at least the API JWKS cache lifetime plus 60 seconds.

Vercel install: npm ci --ignore-scripts. Build: npm run build. Node 24.x.
No SAKER_API_READ_TOKEN is needed. Exempt the MCP endpoint and its public metadata
from deployment protection for the chosen externally reachable acceptance domain;
keep application OAuth mandatory. Do not use a Vercel bypass token as MCP auth.
Configure proxy/log drains to omit Authorization/Cookie headers, bodies, and query
strings on the OAuth callback; disable APM payload capture. Preserve no-store and
no-referrer headers. Do not cache authenticated responses.

Run with the server environment loaded:
    node --experimental-transform-types scripts/connect-ai-preflight.ts

### 5. Complete real acceptance, then release

Use an existing disposable Saker test account with committed workouts (including
exercises/sets), weight, nutrition, recovery, and an editable current Builder plan.
Complete real browser linking in Saker, then real OAuth in ChatGPT/Inspector.
The acceptance runner takes an external MCP access token, **never** a primary
Saker token. Load secrets from an ignored local env file or secure environment.

Required environment:
CONNECT_AI_ACCEPTANCE_MCP_URL, CONNECT_AI_ACCEPTANCE_TOKEN,
CONNECT_AI_ACCEPTANCE_FROM, CONNECT_AI_ACCEPTANCE_TO (offset-bearing instants,
positive range no more than 93 days), CONNECT_AI_ACCEPTANCE_TIMEZONE.
CONNECT_AI_ACCEPTANCE_EVIDENCE selects an ignored .local report path.

    node scripts/connect-ai-acceptance.mjs read

For preview, supply CONNECT_AI_ACCEPTANCE_ACTIONS_FILE containing the exact backend
PlanPreviewRequest {request_id,actions}. Read details first and retain the request
ID on retries. Use a small reversible test-account edit.

    node scripts/connect-ai-acceptance.mjs preview

Open the printed Saker URL, inspect before/after, and explicitly approve. Set
CONNECT_AI_ACCEPTANCE_PREVIEW_EVIDENCE to the preview report and use a different
CONNECT_AI_ACCEPTANCE_EVIDENCE path for apply.

    node scripts/connect-ai-acceptance.mjs apply

The runner checks applied status, duplicate retry and matching semantic readback.
Also open Builder/the Saker app to verify displayed dates/exercises/sets.
Disconnect on Saker, retain the exact prior credential, then:

    node scripts/connect-ai-acceptance.mjs revoked

Repeat negative cases with a second Saker account, different client, read-only
connection, stale version and expired preview. For sync/Data API/Storage/legacy RPC
denials, run the upstream real-stack security matrix; do not add these surfaces
to MCP or send primary tokens to the assistant. Never record account payloads or
credentials in acceptance reports. Capture only versions/status/counts and
redacted screenshots.

## Acceptance evidence and release gates

| Check | Current evidence |
| --- | --- |
| Existing eight reads, pagination/limits/timezones, v1/v2 MCP clients | Synthetic API over real HTTP; passing |
| ES256 delegation and RS256 external verification | Real cryptographic tests; passing |
| Immutable identity/client isolation and approval storage | Real Redis/Lua over REST test bridge; passing |
| Preview → unapproved denial → approve → apply → duplicate → readback | Official MCP client with synthetic semantic API; passing |
| Revocation, stale conflict, foreign target, read-only denial | Automated synthetic/Redis tests; passing |
| CSRF and first-party owner/scope/expiry boundary | HTTP route tests; passing |
| UI sign-in, read-only default, write consent, disconnect, exact approval | Component interaction tests; passing |
| Existing Builder/security/etc. regressions | 282 Node tests (including six acceptance-runner status/privacy regressions) and 246 pre-existing web-auth tests pass |
| UI/HTTP/review-page/discovery tests | Web-auth suite contains 275 tests, including linked-client selection/copy, expired callback denial/restart, failure privacy, explicit connection-list retry, and bodyless API revocation; MCP security suite has 18 tests |
| Production build | Local Next production build and Vercel preview build pass (implementation candidate a494700) |
| GitHub main protection | Enabled; strict MCP and website quality required, administrators included |
| GitHub/Vercel exact candidate checks | Implementation candidate a494700 passed all 562 tests and full GitHub CI. See the latest commit’s required checks. Disabled rollout is separate from hosted acceptance |
| Production database migration and restricted TLS transport | 17 migrations recorded; catalog 47/47, security 15/15, actual restricted-role startup check pass |
| Hosted provider/account linking | PASS: real owner, normal Auth0 email/password link, explicit consent, official SDK authorization-code + S256 flow; no email merge or primary credential in MCP client |
| Eight reads against real Saker account | PASS: all eight tools at 18:09 UTC using the real API and owner-authorized data |
| Real plan preview/approval/apply and Saker display | PASS: notes-only edit, unapproved apply denied, exact approval, apply, duplicate retry, matching semantic readback and visible Calendar notes; native/mobile Builder not tested |
| Real disconnect/old-token rejection | PASS: Saker shows no active connection; the same unexpired external credential receives HTTP 401 after revocation |
| Real stale revision and input limits | PASS: old revision returns conflict with unchanged plan; oversized read arguments rejected |
| Real ChatGPT connection/write execution | Owner reports regular-browser ChatGPT connection working; Saker UI verifies active ChatGPT link with read and approved-plan-change permissions. Detailed ChatGPT read/write execution evidence remains unrecorded |

The [live report](CONNECT_AI_ACCEPTANCE.md) distinguishes the successful one-account
flow from unperformed second-account/client and native/mobile checks. Unit/API
fixtures do not alone prove production database isolation or mobile synchronization. If ChatGPT denies writes for the actual account, record its displayed
limitation and complete the same preview/apply/verify/revoke flow using the
configured standards-compliant client. Do not call that a ChatGPT write success.

## Dependency and CI strategy

vendor/api-client contains only upstream client source/manifest/readme/tsconfig
and its parent tsconfig, byte-for-byte at the authoritative commit.
provenance.json records source SHA and per-file SHA-256. The build checks every
hash and unexpected source files before compiling. .gitattributes prevents
line-ending rewriting. This is an unmodified private source snapshot in the
same owner's private repository, not a forked implementation or public package.

Update only by re-exporting from a reviewed upstream commit and updating the
provenance and hardcoded source pin. Next.js is patched to 16.3.6 in the same major release after the deployment audit
found critical issues in 16.1.0, including
[the Windows RCE advisory](https://github.com/vercel/next.js/security/advisories/GHSA-p293-qw3h-jr36).
The remediation candidate replaces the reachable vulnerable XLSX parser and updates
compatible dependency fixes. Its complete npm audit reports zero advisories; the
earlier audit inventory remains evidence of the baseline, not the candidate result.

No registry login, git submodule initialization,
cross-repository Actions secret or Vercel private Git credential is needed.

The required workflow retains strict MCP/website typechecks, all existing tests
and production build, adds real Redis-backed security tests, and uses read-only
GitHub permissions. Do not remove a failing gate to merge.
