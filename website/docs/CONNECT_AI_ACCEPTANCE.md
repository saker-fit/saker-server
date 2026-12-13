# Connect AI live acceptance — October 4, 2026

The real owner-authorized connection completed normal sign-in, all eight reads,
backend preview, explicit owner approval, apply, duplicate retry, Saker display
verification and immediate revocation. **The entire product is not yet DONE:**
ChatGPT is linked and the owner reports the regular-browser connection working.
Detailed ChatGPT tool execution evidence and the additional production isolation
and recovery checks listed below remain open.

## System and client

- Website under test: protected main `cf0b6b5c8267476f47e82a8ddb4cb8923c42345d`,
  PR #7.
- Production website deployment: Ready.
  Exact-main quality CI: success.
- API runtime: `a87ee15f05d30582782f33edda62eb0fac37b14f`, free Render service,
  canonical `https://api.saker.fit/api/v1`; production Supabase, restricted semantic role.
- Contract: accepted backend handoff.
- External client: official `@modelcontextprotocol/client` **2.1.0**, Streamable HTTP,
  using the registered MCP Inspector public OAuth client and exact loopback callback.
  This was a real SDK client, not a claim that the Inspector graphical UI was tested.
- Auth0 database email/password login, authorization code + S256 PKCE, state and
  issuer verification, explicit consent, resource `https://saker.fit/mcp`.
  Linking separately required the signed-in Saker owner. Google is disabled for
  the linking application; no production Google setup is needed.
- The owner authorized a small note addition to one existing future planned workout.
  The test used real account data. It did not change training load, dates, exercises,
  sets or completed history. The approved note remains; no unapproved cleanup ran.

The MCP client received only its external Auth0 access token. First-party Saker
credentials, database credentials and delegation signing keys were not supplied
to it. Account identifiers, source payloads, tokens and screenshots are excluded
from this repository report. Local evidence files are ignored; private action and
before-state files have restricted local ACLs.

## Observed live results (UTC)

| Time | Check | Result |
| --- | --- | --- |
| 18:07–18:08 | Fresh password identity linking and real external OAuth | PASS; existing Google grant already revoked, no email merge |
| 18:09:00 | Tool discovery and all eight semantic reads | PASS: profile, today, weight, nutrition, workout list, detailed workout, training plan, recovery |
| 18:11:52 | Backend preview of exact notes-only update | PASS; returned immutable preview and review URL |
| 18:12:58 | Apply before approval | `approval_required`; exact plan detail still matched pre-preview state |
| Before 18:18 | Exact user approval on Saker review page | PASS; page displayed Approved |
| 18:18:26 | Apply through external MCP client | `applied` |
| Same run | Retry same preview ID | `applied`, `duplicate:true`; no second change |
| Same run | Semantic planned-workout readback | Matched approved preview, excluding the expected revision change |
| 18:19 | Normal Saker Calendar view, selected workout/date | Added note visibly present; existing date and duration preserved |
| 18:20:09 | New preview request using old target revision | Conflict; exact current detail unchanged |
| Same run | Oversized read window/page size | Rejected; discovery exposes no sync, Storage, SQL, RPC or arbitrary-patch tools |
| 18:20–18:22 | Disconnect and reuse same external credential | UI: Disconnected / no active connections; HTTP **401**, not a timeout or 503 |

All eight read endpoints returned successfully. A real committed workout was
required for the detail test; this does not assert that every possible exercise,
set shape or every history page was exercised. The display check used Saker's
normal Calendar plan view. The existing unsaved Builder tab was preserved; native
Android/iOS synchronization and a separate Builder reload were not performed.

## Production rollout after acceptance

PR #8 merged through protected
main as `725e0ce4bed1356029867b3f830f1a963a3576ed`. Its required quality check
and Vercel preview passed; exact-main quality CI also passed. The production deployment
is Ready, serves `saker.fit`, and visibly offers ChatGPT and MCP Inspector.
The revoked test connection remains absent. A free-host cold start required
one connection-list retry; the retry succeeded.

## Acceptance-runner correction

The installed SDK reports HTTP transport status in `error.data.status`; the runner
previously checked only `error.code`. The real revoked credential correctly received
401, but that reporting mismatch initially caused a false failure. The runner now
records the actual fetch response status, independently of arbitrary JSON-RPC error
data, and closes the SDK normally instead of forcing
`process.exit` while Windows handles are active. Regression tests execute the real
runner with intercepted transport responses: HTTP 401/403 pass; 503, network failure,
and HTTP 200 JSON-RPC errors containing status 401/403 fail. Private response
text/token markers never appear in output. No application
authorization rule or timeout was weakened.

## Remaining gates and exact continuation

1. **ChatGPT connection.** The automated browser's custom MCP dialog still cannot
   load discovery or its callback, but the owner supplied the actual callback
   from their regular browser at approximately 18:30 UTC:
   `https://chatgpt.com/connector_platform_oauth_redirect`.
   Auth0 now has a separate strict third-party native/public client, Saker ChatGPT,
   ID `tpc_9EeSc4uBxrmybJLGkAVhYX`, with that single callback,
   authorization-code grant only, no refresh token grant, and no machine access.
   At 19:23 UTC the grant was saved with the seven explicit Saker scopes for
   user-delegated access. Future permissions are not automatically granted.
   Machine access remains denied, management access stays 0/273, password login
   is enabled, and Google login is disabled. The production allowlist is saved
   with this client and Inspector and is live in production as of 19:33 UTC.
   After manually entering the known endpoints and public client ID, Create
   returned: "Custom apps aren't allowed in this context. Check your workspace
   permissions or security settings" in the embedded browser. This is a
   client-context setup blocker, not evidence of a write-only restriction.
   The owner subsequently added Saker in their regular browser and reported
   "all working now". Saker UI independently shows ChatGPT Connected, with all
   six read permissions and approved plan changes. The creation blocker is
   resolved for that regular-browser connection. Specific ChatGPT tool calls,
   approved write execution and error-handling results were not independently
   recorded; the earlier SDK results remain the detailed execution evidence.
   [Official authentication instructions](https://developers.openai.com/plugins/build/auth)
   require the exact redirect shown by connection management. No callback was
   guessed, no Inspector client was reused, and DCR remains disabled.
2. **Additional live security matrix.** Production second-owner reads/writes,
   cross-client grant reuse, and a separately linked read-only connection were
   not exercised in this one-account run. Existing website HTTP/Redis/cryptographic
   tests cover these cases. Upstream real-stack CI covers delegated API/DB
   isolation, sync/Data API/Storage/legacy-RPC denials, permission boundaries and
   atomic retries. These are distinct evidence, not production multi-account proof.
3. **Native/mobile display and lifecycle breadth.** Verify an actual Builder reload
   and mobile synchronization without overwriting local edits. Moves, adds, deletes,
   exercise replacement, compound plan edits and apply-time concurrent conflicts
   retain upstream automated coverage; this live run proves only the approved
   notes update and preview-time stale-revision conflict.
4. **Storage recovery.** Upstash eviction is disabled and its free store is durable,
   but backup/restore acceptance for immutable identity tombstones is pending.
   Supabase Storage restore-drill acceptance remains an upstream gap. No paid
   hosting or backup subscription has been purchased.
5. **Availability.** Render stays on its free plan as requested. Idle cold starts
   can exceed existing bounded request timeouts; retry may be necessary. No
   keepalive or timeout extension disguises that limitation.

The earlier Inspector test connection remains deliberately revoked. The new
ChatGPT connection is active following fresh linking and consent. Possession
of the old Inspector token does not restore its revoked connection.
Follow [CONNECT_AI.md](CONNECT_AI.md) for deployed configuration and the protected
CI/dependency strategy. The owner-confirmed live ChatGPT connection does not
by itself establish completion of the full release matrix.
