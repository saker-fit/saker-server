import type { AssistantFamily } from "./config.ts";

/**
 * The callback each assistant's own connector feature uses (docs/CONNECT_AI.md).
 * An assistant's host also serves tools other people build (a custom GPT, for
 * example), so registration accepts a hosted assistant only at exactly one of
 * these addresses; any other path on the host is refused (lib/connect-ai/dcr.ts).
 */
export const STANDARD_CALLBACKS: Record<Exclude<AssistantFamily, "local">, readonly string[]> = {
  chatgpt: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  claude: ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"],
};

export type RedirectTrust = "standard" | "nonstandard" | "local";

export function redirectTrust(family: AssistantFamily, redirectUri: string): RedirectTrust {
  if (family === "local") return "local";
  return STANDARD_CALLBACKS[family].includes(redirectUri) ? "standard" : "nonstandard";
}

/** Host and path of a redirect URI for display; never the query string. */
export function redirectDisplay(redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    const path = url.pathname === "/" ? "" : url.pathname;
    return (url.host + path).slice(0, 120);
  } catch {
    return "an unknown address";
  }
}
