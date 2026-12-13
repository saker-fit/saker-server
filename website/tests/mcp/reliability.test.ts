import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SignJWT, generateKeyPair, errors } from "jose";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { PlanDetail, SakerClient } from "@saker/api-client";
import { createEndpoint, type McpDeployment } from "../../lib/mcp/endpoint.ts";
import { createToolServer } from "../../lib/mcp/tools.ts";
import { trustedIngressKey } from "../../lib/connect-ai/ingress.ts";
import { verifyExternal } from "../../lib/connect-ai/identity.ts";
import { emitToolMetric } from "../../lib/connect-ai/telemetry.ts";
import { previewInput } from "../../lib/mcp/plan-inputs.ts";
import type { ConnectConfig } from "../../lib/connect-ai/config.ts";
import { accountA, accountB, instanceId } from "./fixtures.ts";

test("anonymous exhaustion does not charge authenticated capacity or block another account on shared egress", async () => {
  const counts = new Map<string, number>();
  let authorizations = 0;
  const deployment: McpDeployment = {
    resource: "https://saker.example/mcp", allowedOrigins: [], metric: () => {},
    api: { origin: "https://api.saker.example", expectedInstanceId: instanceId, expectedAuthIssuer: "https://primary.example", expectedApiBaseUri: "https://api.saker.example/api/v1" },
    ingressKey: request => trustedIngressKey(request, true),
    rateLimit: async key => {
      const count = (counts.get(key) ?? 0) + 1; counts.set(key, count);
      return count <= (key.startsWith("account-day:") ? 5_000 : key.startsWith("source:") || key.startsWith("account:") ? 120 : key === "authorized-capacity" ? 600 : 60);
    },
    authorize: async token => { authorizations++; return { subject: token.startsWith("owner-a") ? accountA : accountB, clientId: token.includes("client2") ? "client2" : token.includes("client3") ? "client3" : "chatgpt", instanceId, scopes: [], expiresAt: Date.now()/1000 + 50, apiAccessToken: "synthetic" }; },
  };
  const endpoint = createEndpoint(deployment);
  const request = (token?: string) => new Request(deployment.resource, { headers: { "x-vercel-forwarded-for": "192.0.2.1", ...(token ? { Authorization: "Bearer " + token } : {}) } });
  for (let index = 0; index < 600; index++) await endpoint(request());
  assert.equal(authorizations, 0);
  assert.equal(counts.has("authorized-capacity"), false);
  for (let index = 0; index < 60; index++) assert.equal((await endpoint(request("owner-a"))).status, 405);
  assert.equal((await endpoint(request("owner-a"))).status, 429);
  assert.equal((await endpoint(request("owner-b"))).status, 405);
  assert.equal(counts.get("authorized-capacity"), 61);
  for (let index = 0; index < 60; index++) assert.equal((await endpoint(request("owner-a-client2"))).status, 405);
  assert.equal((await endpoint(request("owner-a-client3"))).status, 429);
  assert.equal((await endpoint(request("owner-b"))).status, 405);
});

test("only single-IP deployment-controlled forwarding headers are trusted", () => {
  const request = new Request("https://saker.example/mcp", { headers: { "x-vercel-forwarded-for": "192.0.2.1", "x-forwarded-for": "198.51.100.1" } });
  assert.equal(trustedIngressKey(request, false), null);
  assert.match(trustedIngressKey(request, true)!, /^source:[a-f0-9]{64}$/);
  for (const header of ["", "garbage", "192.0.2.1, 198.51.100.1"]) assert.throws(() => trustedIngressKey(new Request(request.url, { headers: { "x-vercel-forwarded-for": header } }), true));
});

test("normal multi-workout and maximum compound previews keep their review links and complete private review data", async () => {
  for (const count of [3, 20]) {
    const before: PlanDetail[] = Array.from({ length: count }, () => ({
      id: randomUUID(), version: 7, program_id: null, name: "Upper body", workout_type: "lifting", scheduled_date: "2026-10-07", day_of_week: null, duration_minutes: 60, notes: null, target_distance_m: null, target_pace_sec_per_km: null, target_hr_zone: null, completed: false, current: true,
      exercises: Array.from({ length: 6 }, () => ({ id: randomUUID(), catalog_exercise_id: randomUUID(), custom_exercise_id: null, name: "Bench Press", rest_seconds: 90, warmup_rest_seconds: 60, notes: null, sets: Array.from({ length: 4 }, (_, index) => ({ id: randomUUID(), set_number: index + 1, target_reps: 8, target_weight_kg: 25, target_rpe: 7, ...{ target_rir: null }, set_type: "standard", target_duration_seconds: null })) })),
    }));
    const actions = before.map(workout => ({ action: "move" as const, id: workout.id, expected_version: 7, scheduled_date: "2026-10-08" }));
    const preview = { status: "preview" as const, preview_id: randomUUID(), expires_at: new Date(Date.now()+600000).toISOString(), actions, before, after: before.map(workout => ({ ...workout, scheduled_date: "2026-10-08" })) };
    let saved: unknown;
    const handler = createMcpHandler(() => createToolServer({
      caller: { subject: accountA, clientId: "chatgpt", instanceId, scopes: ["planner:read", "planner:write"], expiresAt: Date.now()/1000+50, apiAccessToken: "synthetic" },
      api: { previewPlanChanges: async () => preview } as unknown as SakerClient,
      signal: AbortSignal.timeout(5000), requestId: randomUUID(), metric: () => {},
      capabilities: ["planner_changes_v1"], discovery: async () => { throw new Error("unused"); },
      savePreview: async (_caller, value) => { saved = value; return "https://saker.example/connect-ai/review/" + value.preview_id; },
    }), { responseMode: "auto", legacy: "stateless" });
    try {
      const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "preview_training_plan_changes", arguments: { request_id: randomUUID(), actions } } };
      const response = await handler.fetch(new Request("https://saker.example/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify(body) }), { parsedBody: body });
      const text = await response.text();
      assert.ok(text.includes("review_url")); assert.ok(text.includes(preview.preview_id)); assert.ok(!text.includes('"isError":true')); assert.ok(Buffer.byteLength(text) < 48 * 1024);
      assert.deepEqual(saved, preview); assert.ok(!text.includes("Bench Press"));
    } finally { await handler.close(); }
  }
});

test("valid credentials experiencing provider key outages remain retryable, while invalid tokens deny", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const token = await new SignJWT({ sub: "external-user", azp: "chatgpt", scope: "profile:read" }).setProtectedHeader({ alg: "RS256" }).setIssuer("https://identity.example/").setAudience("https://saker.example/mcp").setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const config = { origin: "https://saker.example", oauthIssuer: "https://identity.example/", clients: [{ id: "chatgpt", name: "ChatGPT" }] } as ConnectConfig;
  for (const error of [new TypeError("PRIVATE fetch failed"), new errors.JWKSTimeout(), new errors.JWKSInvalid()]) await assert.rejects(verifyExternal(config, token, async () => { throw error; }), error => !(error as { status?: number }).status && !String(error).includes("PRIVATE"));
  await assert.rejects(verifyExternal(config, "invalid", async () => publicKey), error => (error as { status?: number }).status === 401);
  await assert.rejects(verifyExternal({ ...config, clients: [] }, token, async () => publicKey), error => (error as { status?: number }).status === 401);
});

test("telemetry admits only bounded safe operational fields and cannot alter results", () => {
  const original = console.info; const lines: unknown[][] = [];
  try {
    console.info = (...args) => { lines.push(args); };
    emitToolMetric({ tool: "get_my_profile", outcome: "ok", latency_ms: 1, request_id: randomUUID() });
    emitToolMetric({ tool: "get_my_profile", outcome: "ok", latency_ms: 1, request_id: randomUUID(), ...{ token: "PRIVATE", subject: "PRIVATE" } });
    assert.equal(lines.length, 1); assert.ok(!JSON.stringify(lines).includes("PRIVATE"));
    console.info = () => { throw new Error("logging unavailable"); };
    assert.doesNotThrow(() => emitToolMetric({ tool: "get_my_profile", outcome: "ok", latency_ms: 1, request_id: randomUUID() }));
  } finally { console.info = original; }
});

test("effort replacement explicitly selects RPE, RIR, or cleared targets and rejects hidden mixed modes", () => {
  const set = { id: randomUUID(), set_number: 1, target_reps: 8, target_weight_kg: 25, target_rpe: null, target_rir: null, set_type: "standard", target_duration_seconds: null };
  const input = (value: unknown) => ({ request_id: randomUUID(), actions: [{ action: "replace_exercises", id: randomUUID(), expected_version: 7, exercises: [{ id: randomUUID(), catalog_exercise_id: randomUUID(), custom_exercise_id: null, name: "Bench Press", rest_seconds: 90, warmup_rest_seconds: 60, notes: null, sets: [value] }] }] });
  for (const targets of [{ target_rpe: 8, target_rir: null }, { target_rpe: null, target_rir: 0 }, { target_rpe: null, target_rir: 2 }, { target_rpe: null, target_rir: null }]) assert.ok(previewInput.safeParse(input({ ...set, ...targets })).success);
  assert.equal(previewInput.safeParse(input({ ...set, target_rpe: 8, target_rir: 2 })).success, false);
  const { target_rir: _omitted, ...incomplete } = set;
  assert.equal(previewInput.safeParse(input(incomplete)).success, false);
});
