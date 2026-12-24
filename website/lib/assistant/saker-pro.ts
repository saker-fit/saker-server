/**
 * Saker Pro on the website (ADR-0009). Off unless the public build flag
 * NEXT_PUBLIC_SAKER_PRO_ENABLED is exactly "true".
 */
export function sakerProEnabled(
  env: Record<string, string | undefined> = {
    // Written out in full so Next inlines it into the browser bundle.
    NEXT_PUBLIC_SAKER_PRO_ENABLED: process.env.NEXT_PUBLIC_SAKER_PRO_ENABLED,
  },
): boolean {
  return env.NEXT_PUBLIC_SAKER_PRO_ENABLED?.trim() === "true";
}
