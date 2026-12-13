import { SakerClient } from "@saker/api-client";
import { BASE_READ_SCOPES } from "../mcp/access.ts";
import { apiOptions } from "./runtime.ts";
import type { ConnectConfig, Permission } from "./config.ts";

/** Offer only scopes the live backend can grant and use; discovery is authoritative. */
export async function availablePermissions(c: ConnectConfig): Promise<Permission[]> {
  const { capabilities } = await new SakerClient({ ...apiOptions(c), accessToken: () => "" }).discover();
  const changes = capabilities.includes("changes_v1");
  return [
    ...BASE_READ_SCOPES,
    ...(capabilities.includes("health_read_v1") ? (["health:read"] as const) : []),
    ...(changes || capabilities.includes("planner_changes_v1") ? (["planner:write"] as const) : []),
    ...(changes ? (["workouts:write", "nutrition:write", "weight:write", "recovery:write"] as const) : []),
  ];
}
