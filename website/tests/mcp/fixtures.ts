import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import {
  AccessDenied,
  READ_SCOPES,
  type AuthorizedCaller,
} from "../../lib/mcp/access.ts";
import { createEndpoint, type McpDeployment } from "../../lib/mcp/endpoint.ts";
import type { ToolMetric } from "../../lib/mcp/tools.ts";

export const accountA = "01996600-0000-7000-8000-000000000001";
export const accountB = "01996600-0000-7000-8000-000000000002";
export const instanceId = "01996600-0000-7000-8000-000000000003";
export const workoutId = "01996600-0000-7000-8000-000000000004";
export const secretMarker = "PRIVATE-NOTES-AND-DATABASE-DETAIL-MARKER";
export const windowArgs = {
  from: "2026-09-01T00:00:00Z",
  to: "2026-09-02T00:00:00Z",
};

async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Listener unavailable");
  return {
    origin: "http://127.0.0.1:" + address.port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

/** Synthetic HTTP Saker API and auth fixtures; never evidence of live provider acceptance. */
export async function fixture() {
  const apiCalls: { path: string; token: string; query: URLSearchParams }[] =
    [];
  const metrics: ToolMetric[] = [];
  const revoked = new Set<string>();
  let denyRate = false;
  let hugeResult = false;
  let pagedResult = false;
  let discoveryOverride: string | undefined;
  const api = await listen((req, res) => {
    const url = new URL(req.url!, api.origin);
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (
      url.pathname === "/.well-known/saker" ||
      url.pathname === "/api/v1/instance"
    ) {
      return json(200, {
        discovery_version: 1,
        instance_id: instanceId,
        canonical_origin: api.origin,
        api_base_uri: discoveryOverride ?? api.origin + "/api/v1",
        supported_api_versions: [1],
        auth_issuer: "https://auth.example/auth/v1",
        capabilities: [
          "profile_read_v1",
          "weight_read_v1",
          "nutrition_summary_v1",
          "workouts_read_v1",
          "planner_read_v1",
          "recovery_read_v1",
        ],
        minimum_client_version: 1,
      });
    }
    const token = req.headers.authorization ?? "";
    apiCalls.push({ path: url.pathname, token, query: url.searchParams });
    const who =
      token === "Bearer api-A"
        ? accountA
        : token === "Bearer api-B"
          ? accountB
          : undefined;
    const error = (status: number, code: string) =>
      json(status, {
        error: {
          code,
          failure_kind: "permanent",
          request_id: randomUUID(),
          message: secretMarker,
        },
      });
    if (!who) return error(401, "invalid_token");
    const page = (items: unknown[]) =>
      json(200, {
        items,
        has_more: pagedResult && !url.searchParams.has("page_token"),
        ...(pagedResult && !url.searchParams.has("page_token")
          ? { next_page_token: "fixture_next" }
          : {}),
      });
    if (url.pathname === "/api/v1/me")
      return json(200, {
        id: who,
        instance_id: instanceId,
        permissions: [...READ_SCOPES],
        private_internal: secretMarker,
      });
    if (url.pathname === "/api/v1/weight")
      return page([
        {
          id: who,
          weight_kg: 70,
          logged_at: windowArgs.from,
          source: "manual",
          user_id: secretMarker,
        },
      ]);
    if (url.pathname === "/api/v1/nutrition/summary")
      return json(200, {
        from: url.searchParams.get("from"),
        to: url.searchParams.get("to"),
        entry_count: 2,
        energy_kcal: 200,
        protein_g: 10,
        carbs_g: 30,
        fat_g: 5,
        internal_food: secretMarker,
      });
    const workout = {
      id: workoutId,
      name: "Strength",
      logged_at: windowArgs.from,
      workout_date: "2026-09-01",
      duration_seconds: 600,
      completion_status: "completed",
    };
    if (url.pathname === "/api/v1/workouts") return page([workout]);
    if (url.pathname.startsWith("/api/v1/workouts/")) {
      if (who !== accountA || url.pathname !== "/api/v1/workouts/" + workoutId)
        return error(404, "not_found");
      return json(200, {
        ...workout,
        notes: secretMarker,
        exercises: [
          {
            id: workoutId,
            name: hugeResult ? "x".repeat(30000) : "Squat",
            equipment: null,
            sets: [
              {
                id: workoutId,
                set_number: 1,
                set_type: null,
                reps: 5,
                weight_kg: 100,
                effective_resistance_kg: 100,
                duration_seconds: null,
                distance_m: null,
                rpe: 8,
                completed: true,
              },
            ],
          },
        ],
      });
    }
    if (url.pathname === "/api/v1/planner")
      return page([
        {
          id: workoutId,
          kind: "workout",
          name: "Scheduled strength",
          scheduled_date: "2026-09-01",
          duration_minutes: 30,
          completed: false,
          skipped: false,
          workout_id: null,
        },
      ]);
    if (url.pathname === "/api/v1/recovery")
      return page([
        {
          id: who,
          type: "sauna",
          started_at: windowArgs.from,
          ended_at: "2026-09-01T00:10:00Z",
          duration_seconds: 600,
          source: "manual",
          temperature_celsius: 80,
          notes: secretMarker,
        },
      ]);
    return error(404, "not_found");
  });
  const caller = (token: string): AuthorizedCaller => ({
    subject: token === "user-B" ? accountB : accountA,
    clientId: "fixture-client",
    instanceId,
    scopes: token === "weight-only" ? ["weight:read"] : [...READ_SCOPES],
    expiresAt: Date.now() / 1000 + (token === "expired" ? -10 : 60),
    apiAccessToken: token === "user-B" ? "api-B" : "api-A",
  });
  const config: McpDeployment = {
    resource: "https://saker.example/mcp",
    api: {
      origin: api.origin,
      expectedInstanceId: instanceId,
      expectedApiBaseUri: api.origin + "/api/v1",
      expectedAuthIssuer: "https://auth.example/auth/v1",
    },
    allowedOrigins: ["https://saker.example"],
    authorize: async (token) => {
      if (
        revoked.has(token) ||
        !["user-A", "user-B", "expired", "weight-only"].includes(token)
      )
        throw new AccessDenied(401);
      return caller(token);
    },
    rateLimit: async () => !denyRate,
    metric: (event) => metrics.push(event),
  };
  const endpoint = createEndpoint(config);
  const mcp = await listen((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      // This fixture models a TLS ingress with a canonical external resource URL.
      const request = new Request("https://saker.example" + req.url, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      });
      const response = await endpoint(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    })().catch(() => {
      res.writeHead(500);
      res.end();
    });
  });
  return {
    apiCalls,
    metrics,
    revoked,
    config,
    endpoint,
    url: new URL("/mcp", mcp.origin),
    denyRate: () => {
      denyRate = true;
    },
    pagedResult: () => {
      pagedResult = true;
    },
    hugeResult: () => {
      hugeResult = true;
    },
    untrustedDiscovery: () => {
      discoveryOverride = "https://attacker.example/api/v1";
    },
    close: async () => {
      await mcp.close();
      await api.close();
    },
  };
}
