# Saker website

The source of saker.fit: the public pages, the logged-in web app (dashboard, plan builder, calendar,
activities, body, trends, import and export, settings), sign in with Saker for AI assistants, and
the `/ops` admin pages. It runs on Next.js and Vercel, with Supabase as the database.

- How it is built, every page, and how to run, test and deploy it: [docs/handbook](docs/handbook/README.md)
- Connecting AI assistants: [docs/CONNECT_AI.md](docs/CONNECT_AI.md)

## Platform Domains

`app.saker.fit` is the canonical logged-in platform domain for the web app.

- Builder: `https://app.saker.fit/builder`
- Arena: `https://app.saker.fit/arena` (hidden by default; see below)

### Arena visibility

Arena is hidden from users unless `NEXT_PUBLIC_SAKER_ARENA_ENABLED=true` is set at build time
(`lib/arena/feature.mjs`). While hidden, the `/arena` rewrite to the Arena app is removed (so
`/arena` returns 404), and no Arena navigation, dashboard/calendar/activities entry points, friend
presence or Arena privacy toggles render. Admin Arena event pages under `/ops/arena/events` stay
reachable by URL for admins, with a banner. The separately deployed Arena app itself is not
affected by this flag; protect it at its own deployment if it must be unreachable.

See [docs/APP_DOMAIN_ROUTING.md](docs/APP_DOMAIN_ROUTING.md) for Vercel ownership, DNS setup, and Arena proxy/base-path notes.
