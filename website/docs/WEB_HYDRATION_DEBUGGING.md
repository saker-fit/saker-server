# Web Hydration Debugging

## BB-3 Root Cause

Production React error #418 was reproduced in dev React by rendering the app with a UTC server timezone and hydrating it in an `America/Phoenix` browser timezone.

The mismatch came from `SakerSettingsPage` formatting account timestamps during client component render:

- Server text: `May 25, 2026`
- Client text: `May 24, 2026`
- Stack: `SakerSettingsPage -> Section(account) -> StatRow(Member since)`

The account timestamps now resolve to deterministic labels in `loadSettingsData`. The client receives and renders the server snapshot instead of calling `new Date()` and `Intl.DateTimeFormat()` during hydration.

## Fixed Components

- `app/(platform)/settings/_components/settings-page.tsx`
  - Uses `data.account.createdAtLabel` and `data.account.lastSignInAtLabel`.
- `lib/settings/settings-data.ts`
  - Formats account labels with the server-resolved settings timezone.
- `app/(platform)/_components/up-next-hero.tsx`
  - Uses UTC formatting for fallback planned-date labels.
- `builder/BuilderPage.tsx`
  - Gives dnd-kit a deterministic `DndContext` id from React `useId()` so draggable `aria-describedby` values match during hydration.
- Root/page cleanup
  - Removed broad `suppressHydrationWarning` from `app/layout.tsx`.
  - Removed isolated suppressors from marketing footer/video markup.
  - Kept the footer server-only so its current-year text is not client-rendered.

## Banned Render-Time Patterns

Do not use these inside SSR-rendered Client Component initial render:

- `Date.now()` or `new Date()` for visible text.
- `Math.random()` or `crypto.randomUUID()` for IDs or keys.
- `Intl.DateTimeFormat` without a fixed server-resolved locale and timezone.
- `typeof window` branches that change rendered markup.
- `localStorage`, `sessionStorage`, `navigator`, viewport, or user-agent reads before hydration.
- Auth/session display that differs between server and client snapshots.
- Path/query-derived labels that use a different value after rewrites.
- Invalid HTML nesting.

Preferred fixes:

- Pass a server snapshot as props.
- Render a stable placeholder and fill client-only values in `useEffect`.
- Use CSS media queries instead of rendering different mobile/desktop trees before hydration.
- Use `useId()` for deterministic React IDs.

## Console-Warning Tests

Run:

```bash
npm run test:hydration
```

Local Linux runs use `/usr/bin/google-chrome` when present. Otherwise install Playwright browsers or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`.

The Playwright helper fails on:

- `Hydration failed`
- `Minified React error #418`
- `Text content did not match`
- related React dev hydration mismatch text

The fixture uses fake public Supabase endpoints and a fake auth cookie. It does not use service-role keys and does not weaken production auth or RLS.
