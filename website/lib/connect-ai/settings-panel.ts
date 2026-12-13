import "server-only";

import { getRuntime } from "@/lib/connect-ai/runtime";
import { connectionOrigin, linkTargets, type LinkTarget } from "@/lib/connect-ai/config";

/** Where Connect AI lives inside Settings. `/connect-ai` redirects here. */
export const CONNECT_AI_SETTINGS_PATH = "/settings";
export const CONNECT_AI_SETTINGS_ANCHOR = "ai-connections";

export type ConnectAiStatusParams = {
  status?: string;
  client?: string;
  reason?: string;
};

export type ConnectAiPanelProps =
  | {
      mode: "saker" | "auth0";
      enabled: boolean;
      endpoint: string;
      targets: LinkTarget[];
      status?: string;
      reason?: string;
      initialClientId?: string;
      /** False when this page is served on another host than the connection origin. */
      onConnectionHost: boolean;
      manageHref: string;
    };

/** Settings URL on the connection origin, carrying the OAuth callback status. */
export function connectAiSettingsUrl(origin: string | null, params: ConnectAiStatusParams = {}) {
  const url = new URL(CONNECT_AI_SETTINGS_PATH, origin ?? "https://placeholder.invalid");
  for (const key of ["status", "client", "reason"] as const) {
    const value = params[key];
    if (value) url.searchParams.set(key, value);
  }
  url.hash = CONNECT_AI_SETTINGS_ANCHOR;
  return origin ? url.href : url.pathname + url.search + url.hash;
}

/**
 * Props for the "Connected assistants" panel in Settings. Linking needs the
 * connection origin's host-only cookies, so on any other host the panel only
 * links there instead of starting a flow.
 */
export function loadConnectAiPanelProps(host: string | null, params: ConnectAiStatusParams): ConnectAiPanelProps {
  const runtime = getRuntime();
  if (!runtime) {
    return {
      mode: "auth0",
      enabled: false,
      endpoint: "https://saker.fit/mcp",
      targets: [],
      onConnectionHost: true,
      manageHref: connectAiSettingsUrl(null),
    };
  }
  const origin = connectionOrigin(runtime.config);
  return {
    mode: runtime.config.authorizationServer === "saker" ? "saker" : "auth0",
    enabled: true,
    endpoint: runtime.config.origin + "/mcp",
    targets: linkTargets(runtime.config),
    status: params.status,
    reason: params.reason,
    initialClientId: params.status === "connected" ? params.client : undefined,
    onConnectionHost: host === new URL(origin).host,
    manageHref: connectAiSettingsUrl(origin),
  };
}
