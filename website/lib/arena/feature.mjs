// Arena is hidden from users unless explicitly enabled. When off, the /arena
// rewrite to the separately deployed Arena app is removed, /arena returns 404,
// and no Arena entry points (nav, CTAs, presence cards, settings) render.
//
// This is a NEXT_PUBLIC_ variable so server code, client components and
// next.config.mjs all read the same value. It is inlined at build time, so
// changing it requires a redeploy.
export function isArenaEnabled() {
  return process.env.NEXT_PUBLIC_SAKER_ARENA_ENABLED === "true";
}
