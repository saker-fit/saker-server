import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import type { ConnectConfig } from "@/lib/connect-ai/config";
vi.mock("server-only", () => ({}));
import { manageConnection } from "@/lib/connect-ai/first-party";

it("creates, lists and revokes through the API's JSON/bodyless HTTP contract", async () => {
  const id = "c24c3475-e53e-4f88-8408-63ab33a0ef97";
  const connection = {
    id, permissions: ["profile:read"], created_at: "2026-10-04T12:00:00Z",
  };
  let revoked = false;
  const server = createServer((request, response) => {
    void (async () => {
      let body = "";
      for await (const chunk of request) body += chunk.toString();
      response.setHeader("Content-Type", "application/json");
      const send = (status: number, value: unknown) => {
        response.writeHead(status).end(JSON.stringify(value));
      };
      // Fastify rejects empty JSON DELETE bodies before the revocation handler.
      if (request.headers["content-type"] === "application/json" && !body)
        return send(400, { code: "FST_ERR_CTP_EMPTY_JSON_BODY" });
      if (request.headers.authorization !== "Bearer test-primary-only")
        return send(401, {});
      if (request.method === "POST" && request.url === "/api/v1/ai/connections") {
        if (request.headers["content-type"] !== "application/json" ||
            JSON.stringify(JSON.parse(body)) !== JSON.stringify({ permissions: ["profile:read"] }))
          return send(400, {});
        return send(200, connection);
      }
      if (request.method === "GET" && request.url === "/api/v1/ai/connections")
        return send(200, { items: [{ ...connection, revoked_at: revoked ? "2026-10-04T12:01:00Z" : null }] });
      if (request.method === "DELETE" && request.url === "/api/v1/ai/connections/" + id && !body) {
        revoked = true;
        return send(200, { revoked: true });
      }
      send(400, {});
    })().catch(() => response.writeHead(500).end());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected loopback listener");
  const config = { apiBase: "http://127.0.0.1:" + address.port + "/api/v1" } as ConnectConfig;
  try {
    expect(await manageConnection(config, "test-primary-only", "POST", ["profile:read"]))
      .toEqual(connection);
    expect(await manageConnection(config, "test-primary-only", "DELETE", id))
      .toEqual({ revoked: true });
    expect(await manageConnection(config, "test-primary-only", "DELETE", id))
      .toEqual({ revoked: true });
    const list = await manageConnection(config, "test-primary-only", "GET");
    expect(list).toEqual({ items: [{ ...connection, revoked_at: "2026-10-04T12:01:00Z" }] });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
