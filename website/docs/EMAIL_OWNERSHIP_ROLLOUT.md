# Current email ownership verification

Existing email/password accounts can verify their current Saker email at `/auth/verify-email` without changing their password. This is required for strict Connect AI release because historically auto-confirmed accounts do not prove email ownership.

The page verifies the current Supabase user and live account/session before requesting `signInWithOtp` for the exact provider-returned email, with `shouldCreateUser: false`. Delivery does not complete verification. `/auth/confirm` GET opens the confirmation screen; only a same-origin user-submitted POST redeems the provider token or code. The server records the authoritative returned user ID and email through the service-only RPC. If saving proof fails after redemption, the page shows that verification is incomplete and offers a fresh link. Neither old `email_confirmed_at` values nor editable user metadata are proof.

The website needs its existing server-only `SUPABASE_SERVICE_ROLE_KEY` for the
service-only proof RPC. Verify the trusted deployment has it; never expose it to
the browser or assistant. Without it, redemption can succeed while proof stays
incomplete and the user must request a fresh confirmation link.

## Release order

1. Apply backend migration `20261005063330_email_ownership_proof.sql` and release the verification UI, callback and backend gates with enforcement OFF. The migration creates a private current-email SHA256 proof and verification timestamp, with an Auth-user cascade. It imports no existing confirmations and sends no email.
2. Configure Supabase Auth's Magic Link email template to link directly to the first-party confirmation endpoint using the token hash, rather than redeeming it at the provider when an email scanner opens the message. The configured redirect already contains the safe `next` query:

   ```html
   <a href="{{ .RedirectTo }}&amp;token_hash={{ .TokenHash }}&amp;type=email">Confirm email ownership</a>
   ```

   For the signup/invite/change-email templates, preserve their correct supported token type and use the same direct token-hash confirmation pattern. Keep the allowed redirect list restricted to the intended first-party hosts. A mail client must arrive at the Saker confirmation screen before the provider token is redeemed.
3. Verify a pilot legacy account: request the link while signed in, open it, explicitly confirm, see verified status, connect, and read the granted profile through the assistant. Exercise an expired link and retry after a simulated proof persistence failure. Confirm a scanner/prefetch GET does not consume the link. Confirm changing the current email requires proof again. Validate the separate Auth0 AI-login verified-email action/claim gate and the same-identity recovery instructions.
4. Explicitly enable the staged policy from a trusted release operation using `public.saker_set_email_ownership_enforcement(true)`. **Strict release is incomplete while this flag is OFF.** Do not announce all accounts as verified merely because the UI or migration is deployed.
5. Check an unproven existing connection: all delegated reads/writes must be denied until verification. New AI connection creation and approval must show the actionable verification requirement. Connection listing/revocation and native/first-party Saker data access remain available. Turning on the proof policy does not revoke grants. A later actual password or current-email change revokes that owner's existing AI grants and requires a fresh Saker sign-in before creating a new connection. Ordinary sign-in, metadata updates and requesting a recovery email do not revoke grants.

There is no mass-email operation. Each signed-in owner requests their own link. After an email changes, a trigger removes the proof even if the email is later reverted. Account deletion cascades proof metadata; a deletion intent denies proof lookup and recording.

The separate Auth0 gate uses `scripts/auth0/require-verified-email.cjs` in the
dedicated tenant's post-login flow. Configure `LINK_CLIENT_ID` and
`MCP_RESOURCE=https://saker.fit/mcp`, test verified/unverified login and refresh,
then set website `CONNECT_AI_REQUIRE_VERIFIED_EMAIL=true`. Both ID and access
tokens must contain the issuer-signed exact boolean
`https://saker.fit/email_verified: true`; editable metadata cannot satisfy it.
Identity binding continues to use issuer/subject, and never email. Tokens minted
before this gate must reauthorize. No privileged Management API credential is used.

## Recovery

For a Saker email requirement, follow **Verify your Saker email** and request a new one-time link. Delivery failures, expired links and failed proof persistence stay visibly incomplete and retryable. Signing in with the existing password remains available.

For `identity_email_unverified`, verify the email for the separate AI connection login. If a verification email is unavailable, start Connect again, choose **Forgot password** on the AI login screen, complete that email recovery, and connect with the same AI identity. The Saker password does not need to change for Saker ownership verification.

## Local acceptance

`scripts/release/test/email_ownership_proof.sql` in the backend validates old timestamps/fake metadata, foreign-email rejection, function/table ACLs, strict enforcement for existing delegated grants and new connections, current-email changes/reversion, Auth cascade and deletion intent. Website regressions cover delivery to the current server-derived email, scanner-safe and one-use confirmation, provider-returned proof authority, transient failures, explicit recovery UI and owner transition cancellation. All SQL fixtures and policy changes roll back; website tests send no real mail.
