import assert from "node:assert/strict";
import { test } from "node:test";
import { Temporal } from "@js-temporal/polyfill";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { Client as LegacyClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport as LegacyTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  createEndpoint,
  protectedResourceMetadata,
} from "../../lib/mcp/endpoint.ts";
import { mcpDeployment } from "../../lib/mcp/deployment.ts";
import { todayWindow } from "../../lib/mcp/tools.ts";
import { LIMITS } from "../../lib/mcp/limits.ts";
import {
  fixture,
  accountA,
  accountB,
  workoutId,
  secretMarker,
  windowArgs,
} from "./fixtures.ts";

async function connect(url: URL, token = "user-A") {
  const client = new Client({
    name: "saker-http-acceptance-fixture",
    version: "1",
  });
  await client.connect(
    new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: "Bearer " + token } },
    }),
  );
  return client;
}

test("shipped public endpoint and discovery fail closed, including with credentials", async () => {
  assert.equal(mcpDeployment, null);
  for (const method of ["POST", "GET", "DELETE"]) {
    const response = await createEndpoint(mcpDeployment)(
      new Request("https://saker.fit/mcp", {
        method,
        headers: { Authorization: "Bearer ignored" },
      }),
    );
    assert.equal(response.status, 503);
    assert.equal(response.headers.has("www-authenticate"), false);
  }
  assert.equal(protectedResourceMetadata(mcpDeployment).status, 503);
});

// The fixture advertises only the original read capabilities, so exactly these contract tools are offered.
const LIVE_READ_TOOLS = ["get_my_profile", "get_today_summary", "get_weight_history", "get_nutrition_summary", "list_workouts", "get_workout", "get_training_plan", "get_recovery_summary"];
test("real SDK v2 client over loopback HTTP discovers and calls all eight live tools, sequentially and in parallel", async () => {
  const f = await fixture();
  const client = await connect(f.url);
  try {
    const list = await client.listTools();
    assert.deepEqual(
      list.tools.map((t) => t.name).sort(),
      [...LIVE_READ_TOOLS].sort(),
    );
    for (const tool of list.tools) {
      assert.equal(tool.annotations?.readOnlyHint, true);
      assert.equal(tool.annotations?.destructiveHint, false);
      assert.equal(tool.annotations?.openWorldHint, false);
      assert.ok(tool.title && tool.description?.startsWith("Read-only."));
    }
    const calls = [
      ["get_my_profile", {}],
      ["get_today_summary", { timezone: "America/Phoenix" }],
      ["get_weight_history", windowArgs],
      ["get_nutrition_summary", windowArgs],
      ["list_workouts", windowArgs],
      ["get_workout", { id: workoutId }],
      ["get_training_plan", { from: "2026-09-01", to: "2026-09-02" }],
      ["get_recovery_summary", windowArgs],
    ] as const;
    for (const [name, args] of calls) {
      const result = await client.callTool({ name, arguments: args });
      assert.notEqual(
        result.isError,
        true,
        name + ": " + JSON.stringify(result),
      );
      assert.ok(result.structuredContent);
      assert.ok(
        Buffer.byteLength(JSON.stringify(result)) < LIMITS.resultBytes + 1024,
      );
      assert.ok(!JSON.stringify(result).includes(secretMarker));
    }
    const parallel = await Promise.all([
      client.callTool({ name: "get_my_profile", arguments: {} }),
      client.callTool({ name: "get_weight_history", arguments: windowArgs }),
    ]);
    assert.ok(parallel.every((r) => !r.isError));
    assert.ok(f.apiCalls.every((c) => c.token === "Bearer api-A"));
    assert.ok(!JSON.stringify(f.metrics).includes(secretMarker));
    assert.ok(!JSON.stringify(f.metrics).includes("api-A"));
    assert.ok(!JSON.stringify(f.metrics).includes(accountA));
    const nutritionCall = f.apiCalls.find((c) =>
      c.path.endsWith("nutrition/summary"),
    );
    assert.equal(nutritionCall?.query.has("limit"), false);
  } finally {
    await client.close();
    await f.close();
  }
});

test("supported legacy SDK client negotiates Streamable HTTP and reconnects without session state", async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < 2; index++) {
      const client = new LegacyClient({
        name: "saker-legacy-fixture",
        version: "1",
      });
      await client.connect(
        new LegacyTransport(f.url, {
          requestInit: { headers: { Authorization: "Bearer user-A" } },
        }),
      );
      assert.equal((await client.listTools()).tools.length, LIVE_READ_TOOLS.length);
      assert.notEqual(
        (await client.callTool({ name: "get_my_profile", arguments: {} }))
          .isError,
        true,
      );
      await client.close();
    }
  } finally {
    await f.close();
  }
});

test("scope checks are independent and happen before any API request; weight read does not grant other domains", async () => {
  const f = await fixture();
  const client = await connect(f.url, "weight-only");
  try {
    const read = await client.callTool({
      name: "get_weight_history",
      arguments: windowArgs,
    });
    assert.notEqual(read.isError, true);
    f.apiCalls.length = 0;
    for (const name of [
      "get_my_profile",
      "get_nutrition_summary",
      "get_today_summary",
    ]) {
      await assert.rejects(
        client.callTool({
          name,
          arguments:
            name === "get_today_summary" ? { timezone: "UTC" } : windowArgs,
        }),
      );
    }
    assert.equal(f.apiCalls.length, 0);
    assert.ok(
      !(await client.listTools()).tools.some((t) =>
        [
          "log_weight",
          "log_water",
          "sync_push",
          "sync_pull",
          "sync_snapshot",
        ].includes(t.name),
      ),
    );
  } finally {
    await client.close();
    await f.close();
  }
});

test("per-request callers stay isolated; foreign and absent workout IDs have indistinguishable results", async () => {
  const f = await fixture();
  const [a, b] = await Promise.all([connect(f.url), connect(f.url, "user-B")]);
  try {
    const profiles = await Promise.all(
      [a, b].map((c) => c.callTool({ name: "get_my_profile", arguments: {} })),
    );
    assert.deepEqual(
      profiles.map((p) => (p.structuredContent as { id: string }).id),
      [accountA, accountB],
    );
    const foreign = await b.callTool({
      name: "get_workout",
      arguments: { id: workoutId },
    });
    const absent = await b.callTool({
      name: "get_workout",
      arguments: { id: accountB },
    });
    assert.equal(foreign.isError, true);
    assert.deepEqual(foreign.content, absent.content);
    const before = f.apiCalls.length;
    const selected = await a.callTool({
      name: "get_my_profile",
      arguments: { user_id: accountB },
    });
    assert.equal(selected.isError, true);
    assert.equal(f.apiCalls.length, before);
  } finally {
    await a.close();
    await b.close();
    await f.close();
  }
});

test("expired and revoked fixture authorizations fail on the next request", async () => {
  const f = await fixture();
  try {
    await assert.rejects(connect(f.url, "expired"));
    const client = await connect(f.url);
    await client.callTool({ name: "get_my_profile", arguments: {} });
    f.revoked.add("user-A");
    const before = f.apiCalls.length;
    await assert.rejects(
      client.callTool({ name: "get_my_profile", arguments: {} }),
    );
    assert.equal(f.apiCalls.length, before);
    await client.close();
  } finally {
    await f.close();
  }
});

test("bounds, unknown owner arguments, result caps, origin, session, query token, and rate limit failures", async () => {
  const f = await fixture();
  const client = await connect(f.url);
  const request = (headers: Record<string, string> = {}, body = "{}") =>
    new Request(f.config.resource, {
      method: "POST",
      headers: {
        Authorization: "Bearer user-A",
        "content-type": "application/json",
        ...headers,
      },
      body,
    });
  try {
    assert.equal(
      (await f.endpoint(request({ Origin: "https://attacker.example" })))
        .status,
      403,
    );
    assert.equal(
      (await f.endpoint(request({ "mcp-session-id": "user-B-session" })))
        .status,
      400,
    );
    assert.equal(
      (
        await f.endpoint(
          new Request(f.config.resource + "?access_token=secret"),
        )
      ).status,
      400,
    );
    assert.equal(
      (await f.endpoint(request({}, "x".repeat(LIMITS.requestBytes + 1))))
        .status,
      413,
    );
    assert.equal(
      (await f.endpoint(request({ "content-encoding": "gzip" }))).status,
      415,
    );
    for (const arguments_ of [
      { ...windowArgs, limit: 51 },
      { ...windowArgs, user_id: accountB },
      { ...windowArgs, from: "2026-01-01T00:00:00Z" },
      { ...windowArgs, page_token: "x".repeat(513) },
    ]) {
      const before = f.apiCalls.length;
      assert.equal(
        (
          await client.callTool({
            name: "get_weight_history",
            arguments: arguments_,
          })
        ).isError,
        true,
      );
      assert.equal(f.apiCalls.length, before);
    }
    f.hugeResult();
    const tooLarge = await client.callTool({
      name: "get_workout",
      arguments: { id: workoutId },
    });
    assert.equal(tooLarge.isError, true);
    assert.ok(JSON.stringify(tooLarge).includes("size limit"));
    f.denyRate();
    assert.equal((await f.endpoint(request())).status, 429);
  } finally {
    await client.close();
    await f.close();
  }
});

test("official Saker client rejects changed discovery location before forwarding a token", async () => {
  const f = await fixture();
  const client = await connect(f.url);
  try {
    f.untrustedDiscovery();
    const result = await client.callTool({
      name: "get_my_profile",
      arguments: {},
    });
    assert.equal(result.isError, true);
    assert.equal(f.apiCalls.length, 0);
  } finally {
    await client.close();
    await f.close();
  }
});

test("today uses civil-day DST boundaries, not UTC midnight or a fixed 24 hours", () => {
  const spring = todayWindow(
    "America/New_York",
    Temporal.Instant.from("2026-03-08T16:00:00Z"),
  );
  assert.equal(spring.from, "2026-03-08T05:00:00Z");
  assert.equal(spring.to, "2026-03-09T04:00:00Z");
  const autumn = todayWindow(
    "America/New_York",
    Temporal.Instant.from("2026-11-01T16:00:00Z"),
  );
  assert.equal(
    Temporal.Instant.from(autumn.to).epochMilliseconds -
      Temporal.Instant.from(autumn.from).epochMilliseconds,
    25 * 3600000,
  );
  assert.throws(() => todayWindow("+03:00"));
  assert.throws(() => todayWindow("Not/A_Timezone"));
});
