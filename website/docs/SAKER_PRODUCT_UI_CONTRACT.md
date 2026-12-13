# Saker Product UI Contract

This contract keeps the logged-in Saker product surfaces coherent across
`saker_website` and the separate `saker_connect` Arena deployment. Do not merge
the repos or introduce a shared package unless the deployment model changes.

## Visual Foundation

- Background: `#0b0f14` for the app shell and `#09090b` for dense workspaces.
- Sidebar: `#080b10`, 1px `rgba(255,255,255,0.10)` right border.
- Panels/cards: 8px radius, `rgba(255,255,255,0.03)` or `#111113`, 1px
  `rgba(255,255,255,0.10)` border.
- Inputs: 8px radius, dark field fill, white text, muted placeholder, blue focus
  ring.
- Primary actions: Saker blue `#3b82f6`; hover `#2563eb`.
- Success/connected states: green only for status, completion, and connected
  feedback, not primary navigation or form actions.
- Danger states: red only for destructive actions and blocking errors.
- Typography: `Space Grotesk` for authenticated app and dense tools.
- Icons: use `lucide-react` when available. Handwritten SVGs should only remain
  for domain visuals that lucide does not cover.

## Navigation

The platform rail is the single global navigation pattern:

- Expanded width: 256px.
- Collapsed width: 80px.
- Mobile drawer width: `min(18rem, calc(100vw - 2rem))`.
- Items: Dashboard, Builder, Arena, Calendar, Activities, Settings.
- Active state: blue-tinted background, white text, subtle blue ring.
- Footer owns account identity and sign out/sign in.

`saker_website` owns the canonical React implementation in `SakerAppShell`.
`saker_connect` mirrors the same behavior locally for `/arena` because Arena is
served by a Vite deployment through a proxy.

## Workspace Behavior

- Standard pages use the shell top bar and constrained content width.
- Builder uses dense shell mode on `app.saker.fit/builder`; standalone Builder
  remains full-screen on non-app hosts.
- Builder must not duplicate account controls in embedded mode because the
  shell sidebar footer owns account actions.
- Builder toolbox is workspace navigation, not global navigation. It stays
  directly left of the plan canvas.
- Arena shows the platform rail during entry/lobby screens and hides it inside
  active worlds to preserve the training experience.

## Interaction States

- All interactive controls must have visible focus states.
- Buttons use 8px radius, stable heights, and icon + text when the command is
  not obvious from icon alone.
- Dialogs use dark panels, `role="dialog"`/`aria-modal` where appropriate, and
  consistent primary/secondary/danger actions.
- Empty and loading states use the same panel style as the surrounding surface.

## Verification

When changing this contract or a shared surface, verify:

- Dashboard, Calendar, Activities, Settings still match the shell baseline.
- Embedded and standalone Builder keep the same functionality and improve visual
  consistency.
- Arena entry/lobby matches the platform rail and action styling.
- Active Arena worlds remain full-screen with no persistent global rail.
