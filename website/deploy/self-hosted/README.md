# The website on a self-hosted Saker server

A self-hosted Saker server (the Saker Community Server kit in
`sakerpro-android/server/community`) can serve this website at its own
address, next to the app's server. People on that server then sign in on the
web with the same account they use in the app.

## How the kit builds it

The kit's `web` service builds `deploy/self-hosted/Dockerfile` from a copy of
this repository (`SAKER_WEBSITE_DIR` in the kit's `.env`) with three build
arguments:

| Argument | Value |
| --- | --- |
| `SAKER_ORIGIN` | The server's public address, for example `https://fit.example.com` |
| `SAKER_ANON_KEY` | The server's public key (the same one the app gets) |
| `SAKER_BUILT_IN_AI` | `true` when the operator provides the built-in AI with their own key |

These are build arguments because Next.js writes `NEXT_PUBLIC_` values into the
browser code. The image sets `NEXT_PUBLIC_SAKER_SELF_HOSTED=true`, which is
never set on Saker Cloud. The container listens on `127.0.0.1:3100` inside
the gateway's network; the gateway (Caddy) sends every path the app's server
does not handle to it.

At run time the container gets `SUPABASE_SERVICE_ROLE_KEY` (account deletion
and the email check) and the server's own Saker API settings
(`SAKER_API_ORIGIN`, `SAKER_API_BASE_URI`, `SAKER_API_INSTANCE_ID`,
`SAKER_PRIMARY_AUTH_ISSUER`) for the assistant's data tools.

## What is included

Everything in the logged-in product: dashboard, Builder, calendar, activities
(with FIT upload), strength, body, trends, performance, progression, imports
and export, settings, the assistant (with your own OpenAI, Anthropic or Gemini
key, or the server's built-in AI when the operator turned it on), sign-in,
sign-up, password reset, onboarding, account deletion, the importers under
`/migrate`, event share pages and the app download page.

`/` opens the dashboard, as on `app.saker.fit`.

## What is left out

These need Saker Cloud and are not served (`lib/self-hosted.mjs`):

- Marketing pages (`/start`, `/blog`) and Saker Pro sales (`/pro`): they lead
  to `/`.
- Saker Cloud's privacy policy, terms, refund policy and support pages: they
  lead to `/about-server`, which shows the operator's name, privacy notice and
  contact from the server's discovery document.
- The admin pages for Saker Cloud's own catalogues and services (food flags,
  challenges, race review, medals, health, screenshot studio), Arena, and
  Connect AI (`/mcp`, `/oauth`, `/connect-ai`): assistants sign in through
  saker.fit.
- Cloudflare Turnstile on sign-in: the server's own sign-in service has no
  CAPTCHA.

## Admin pages for the operator

The rest of the admin area runs for the server's operator: content reports
(`/ops/reports`, where `/ops` leads), the word filter, accounts, other servers
(blocking a server, following and clubs across servers) and the audit log.
The operator gives their own account the admin role with the kit's
`./users.sh admin EMAIL`. As on Saker Cloud, the pages open only after
two-step verification: the first visit to `/ops` asks the operator to set up
an authenticator app.

## Behind the gateway

Next.js sees only its local address (`http://localhost:3100`) behind the
gateway. The site therefore takes its public origin from
`NEXT_PUBLIC_SITE_URL` for same-origin checks and redirects
(`lib/security/request-origin.ts`), and the gateway sends
`X-Forwarded-Proto: http` so that Next.js keeps its internal rewrites local.
Session cookies are `Secure` whenever the server's address is HTTPS. HSTS is
sent for the server's own host only, without `includeSubDomains` or preload.
