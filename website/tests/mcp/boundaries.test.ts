import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  createEndpoint,
  protectedResourceMetadata,
} from "../../lib/mcp/endpoint.ts";
import { fixture, secretMarker, windowArgs } from "./fixtures.ts";

test("explicit continuation preserves official pages; today never labels a partial page complete", async () => {
  const f = await fixture();
  f.pagedResult();
  const client = new Client({ name: "pagination-fixture", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(f.url, {
        requestInit: { headers: { Authorization: "Bearer user-A" } },
      }),
    );
    const today = await client.callTool({
      name: "get_today_summary",
      arguments: { timezone: "UTC" },
    });
    assert.equal(today.isError, undefined);
    assert.equal(
      (today.structuredContent as Record<string, unknown>).complete,
      false,
    );
    assert.equal(f.apiCalls.length, 5);
    const first = await client.callTool({
      name: "get_weight_history",
      arguments: { ...windowArgs, limit: 1 },
    });
    assert.equal(
      (first.structuredContent as Record<string, unknown>).has_more,
      true,
    );
    assert.equal(
      (first.structuredContent as Record<string, unknown>).next_page_token,
      "fixture_next",
    );
    const second = await client.callTool({
      name: "get_weight_history",
      arguments: {
        ...windowArgs,
        limit: 1,
        page_token: "fixture_next",
      },
    });
    assert.equal(
      (second.structuredContent as Record<string, unknown>).has_more,
      false,
    );
    assert.equal(f.apiCalls.length, 7);
    assert.equal(f.apiCalls.at(-1)?.query.get("page_token"), "fixture_next");
    assert.equal(f.apiCalls.at(-1)?.query.get("from"), windowArgs.from);
  } finally {
    await client.close();
    await f.close();
  }
});

test("missing authentication, discovery challenge, malformed provider result and dependency failures deny closed", async () => {
  const f = await fixture();
  const request = (token?: string) =>
    new Request(f.config.resource, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: "{}",
    });
  try {
    const anonymous = await f.endpoint(request());
    assert.equal(anonymous.status, 401);
    assert.ok(
      anonymous.headers
        .get("www-authenticate")
        ?.includes("/.well-known/oauth-protected-resource/mcp"),
    );
    const metadata = await protectedResourceMetadata(f.config).json();
    assert.equal(metadata.resource, f.config.resource);
    assert.deepEqual(metadata.authorization_servers, [
      f.config.api.expectedAuthIssuer,
    ]);
    assert.ok(
      metadata.scopes_supported.every((s: string) => s.endsWith(":read")),
    );
    const failure = createEndpoint({
      ...f.config,
      authorize: async () => {
        throw new Error(secretMarker);
      },
    });
    const failed = await failure(request("user-A"));
    assert.equal(failed.status, 503);
    assert.ok(!(await failed.text()).includes(secretMarker));
    const malformed = createEndpoint({
      ...f.config,
      authorize: async (...args) => ({
        ...(await f.config.authorize(...args)),
        instanceId: "invalid",
      }),
    });
    assert.equal((await malformed(request("user-A"))).status, 401);
    const limiter = createEndpoint({
      ...f.config,
      rateLimit: async () => {
        throw new Error(secretMarker);
      },
    });
    assert.equal((await limiter(request("user-A"))).status, 503);
    assert.equal(f.apiCalls.length, 0);
  } finally {
    await f.close();
  }
});

test("disconnect cancels a hung authorization dependency without returning private data", async () => {
  const f = await fixture();
  try {
    const controller = new AbortController();
    const endpoint = createEndpoint({
      ...f.config,
      authorize: async () => new Promise(() => {}),
    });
    const response = endpoint(
      new Request(f.config.resource, {
        method: "POST",
        headers: {
          Authorization: "Bearer user-A",
          "content-type": "application/json",
        },
        body: "{}",
        signal: controller.signal,
      }),
    );
    controller.abort();
    assert.equal((await response).status, 504);
    assert.equal(f.apiCalls.length, 0);
  } finally {
    await f.close();
  }
});

test("MCP domain layer cannot import Supabase clients or server secrets", () => {
  for (const filename of readdirSync("lib/mcp").filter((name) =>
    name.endsWith(".ts"),
  )) {
    const source = readFileSync("lib/mcp/" + filename, "utf8");
    assert.doesNotMatch(
      source,
      /from\s+["'][^"']*(?:supabase|app-hub|settings-data|admin\/)/i,
    );
    assert.doesNotMatch(source, /process\.env|service_role|SUPABASE_SERVICE/i);
  }
});
