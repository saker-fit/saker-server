# Saker website handbook

As of 2026-11-27, `origin/main` at `2674d3dd` (merge of pull request 40, committed 2026-11-22).

This folder is a current map of the website: what it serves, how it is built, and how it is run.
It was written from the code on `main` and cross-checked against the existing documents in `docs/`.
It adds new files only and changes nothing else.

## Since these pages were written (2026-12-11)

Most pages describe `main` on 2026-11-27. Added since then: the self-hosted website build
(`NEXT_PUBLIC_SAKER_SELF_HOSTED=true`, `deploy/self-hosted/`) and `/about-server`; `/ops/reports`
with reports from other Saker servers; the privacy policy's federation section; the badge
collection (criteria version 3) on Progression and Performance; the Builder's compact phone
layout. Self-hosting and federation ship at launch. The Saker API origin is `https://saker.fit`.

## Pages

| Page | What it answers |
| --- | --- |
| [Surfaces](SURFACES.md) | Every public page, logged-in page, admin page and API route, and what each does |
| [Architecture](ARCHITECTURE.md) | Hosts and routing, sign-in, security headers, how data is read and written, the MCP server, the code layout |
| [Operations](OPERATIONS.md) | Environment variables, deployment, CI, tests, the database schema check, routine tasks |
| [Document guide](DOCUMENT_GUIDE.md) | Which existing documents are current, and statements that are out of date |

The app, the database and the Saker API are documented in `saker-fit/saker-server` under
`docs/handbook/`.

## The website in one paragraph

One Next.js 16 application, deployed on Vercel, answers on two hosts. `saker.fit` is the public
site: marketing, the blog, legal pages, app download, the Saker Pro checkout for Android, importers
for Hevy, Strong and MacroFactor exports, event pages, and the "Connect AI" MCP server with its
sign-in endpoints. `app.saker.fit` is the logged-in product: a dashboard, the training Builder, a
calendar, activities, strength, body, trends, performance, progression, an AI assistant, import and
export, and settings. `/ops` is the admin area. The website owns no database of its own: it reads
and writes the same Supabase project as the mobile app, under the signed-in person's session, and
calls the Saker API for assistant work.

## How it fits the product direction

Owner's direction, 2026-11-27: Saker should be a store-released app that is better than Strava,
Hevy and MacroFactor in one app, fully usable for free, charging only for things that make sense to
charge for, such as AI.

The website's part in that:

- **Getting people in.** The home page, `/get-app` and the store badges (they appear once
  `NEXT_PUBLIC_SAKER_APP_STORE_URL` / `NEXT_PUBLIC_SAKER_PLAY_STORE_URL` are set in Vercel).
- **Getting their history in.** `/migrate` imports Hevy, Strong and MacroFactor exports, and
  Activities accepts FIT files. A person can switch without losing years of logs.
- **Getting their data out.** A full data export and an athlete profile export, both free.
- **The big-screen tools.** The Builder for writing training programs, and the dashboards for
  strength, body, trends and performance.
- **The paid plan.** Saker Pro is sold in the app through the App Store (and Google Play later).
  `/pro` and the APK download are left from the dropped direct-APK plan (owner decision,
  2026-12-06) and sell or offer nothing while their variables are unset, as in production.
  Nothing on the site is paid.
- **Trust.** Privacy policy, terms, refund policy, support, and account deletion.

## Related projects

| Project | Relationship |
| --- | --- |
| `saker-fit/saker-server` | The mobile app, the database migrations and the Saker API. The website vendors its API client |
| `saker_connect` | The Arena app (live rides and runs). A separate Vercel project, proxied under `/arena` when Arena is switched on. Not part of this repository and hidden by default |

## A note on Next.js

This repository uses Next.js 16, which differs from older versions. `AGENTS.md` requires reading
the guide in `node_modules/next/dist/docs/` before writing code. One visible difference: request
interception lives in `proxy.ts`, not `middleware.ts`.
