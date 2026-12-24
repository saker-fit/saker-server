# Deep Link Association Files

These files must be served over HTTPS with `200 OK`, `Content-Type: application/json`, and no redirects.

## Android

- `package_name` must match the Flutter Android `applicationId` in `android/app/build.gradle`.
- Production SHA-256 fingerprints must come from Google Play Console -> App Integrity -> App Signing certificate.
- Do not use a local debug keystore fingerprint in production.

## iOS

- `BUNDLE_ID` must match the Xcode Runner bundle identifier.
- `TEAM_ID` must match the Apple Developer team identifier.
- Apple does not support redirects when fetching the AASA file.

## Canonical host

- Apex `https://saker.fit` is the only accepted production deep-link host.
- `www.saker.fit` must redirect to apex after apex serves direct `200` for both association files.

## Current Saker entries

- Dec 6 2026: `com.sakerpro.saker_pro` lists the owner's upload key, `C1:CF:21:E1:…:29:3B:DB`
  (alias `upload`). The release build script refuses an Android release build until this file names
  a release certificate. The debug certificate `8B:2E:58:9D:…:E2:44:AA` (the Nov 12 2026 test
  exception) was removed. Add the Play Console App Signing certificate (App integrity) next to the
  upload key after the first Play upload; Play installs are signed with that key.
- The app's manifest verifies only `/connect-ai/review/`, `/event/`, `/club/` (club invites) and `/recipe/`. It never claims `/oauth/*`,
  `/login`, or `/auth/*`, so assistant sign-in and password reset stay in the browser.
- The obsolete `com.sakerfit.saker_fit` entry was removed on Nov 14 2026; no build uses that package.
- A link the app does not open lands on a web page: `/connect-ai/review/<id>` is the review page and
  `/event/<id>` (`app/event/[id]/page.tsx`) names the race when it is in Saker's published listings
  (never who shared it or their result, and never a RunSignup race) and points the visitor to the app. `/club/<code>`
  (`app/club/[code]/page.tsx`) shows the invite code, never the club.
  `/recipe/<token>` (`app/recipe/[token]/page.tsx`) points the visitor to the app.
  `/join/<host>[/<code>]` (`app/join/`) explains a self-hosted server's join link.
- The iOS AASA lists the same five paths for `STAMVBUJRB.com.sakerpro.sakerPro`.
