import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { assistantToolInputSchema, assistantToolsFor, type SakerClient, type SakerScope } from "@saker/api-client";
import { createRuntime } from "../../lib/connect-ai/runtime.ts";
import { createEndpoint } from "../../lib/mcp/endpoint.ts";
import { BASE_READ_SCOPES, READ_SCOPES, WRITE_SCOPES, type AuthorizedCaller } from "../../lib/mcp/access.ts";
import { createToolServer, DATA_NOT_INSTRUCTIONS, mcpToolDescription, READ_RESULT_IS_DATA, requiredScopes } from "../../lib/mcp/tools.ts";
import { isChangesetPreview, type StoredPreview } from "../../lib/connect-ai/store.ts";
import { accountA, instanceId } from "./fixtures.ts";
import { changesetScopes } from "../../lib/mcp/contract-api.ts";
import { NOW, setup, fakeApi } from "./redis-fixture.ts";

const ALL_CAPABILITIES = [...new Set(assistantToolsFor("mcp").map((tool) => tool.capability))];
async function listed(options: { scopes: readonly SakerScope[]; capabilities: readonly string[]; hooks?: boolean }) {
  return (await rpc(options, "tools/list", undefined) as { tools: { name: string; description: string; inputSchema: unknown; title?: string; _meta?: { securitySchemes: { scopes: string[] }[] } }[] }).tools;
}
async function rpc(options: { scopes: readonly SakerScope[]; capabilities: readonly string[]; hooks?: boolean; live?: boolean }, method: string, params: Record<string, unknown> | undefined) {
  const caller: AuthorizedCaller = { subject: accountA, clientId: "fixture", instanceId, scopes: options.scopes, expiresAt: Date.now() / 1000 + 50, apiAccessToken: "unused" };
  const hook = async () => { throw new Error("unused"); };
  const handler = createMcpHandler(() => createToolServer({
    caller, api: {} as SakerClient, requestId: randomUUID(), signal: AbortSignal.timeout(5000), metric: () => {},
    capabilities: options.capabilities,
    discovery: options.live ? async () => ({ api_base_uri: "https://api.example/api/v1", capabilities: options.capabilities }) as never : hook,
    ...(options.hooks ? { savePreview: hook, applyApproved: hook, applyApprovedChangeset: hook } : {}),
  }), { responseMode: "auto", legacy: "stateless" });
  try {
    const body = { jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) };
    const response = await handler.fetch(new Request("https://saker.example/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify(body) }), { parsedBody: body });
    return parse(await response.text()).result as Record<string, unknown>;
  } finally { await handler.close(); }
}
function parse(text: string): { result?: Record<string, unknown>; error?: unknown } {
  const data = text.startsWith("event:") || text.startsWith("data:") ? text.split("\n").find((line) => line.startsWith("data:"))!.slice(5) : text;
  return JSON.parse(data);
}
const names = (tools: { name: string }[]) => tools.map((t) => t.name).sort();

test("tools, titles, descriptions and input schemas come from the shared contract", async () => {
  const tools = await listed({ scopes: [...READ_SCOPES, ...WRITE_SCOPES], capabilities: ALL_CAPABILITIES, hooks: true });
  assert.deepEqual(names(tools), assistantToolsFor("mcp").map((t) => t.name).sort());
  for (const tool of tools) {
    const contract = assistantToolsFor("mcp").find((t) => t.name === tool.name)!;
    assert.equal(tool.description, mcpToolDescription(contract));
    assert.ok(tool.description.startsWith(contract.description));
    assert.equal(tool.title, contract.title);
    assert.deepEqual(tool.inputSchema, assistantToolInputSchema(contract));
  }
});

test("FX-01: instructions and read tool descriptions say tool results are data, not instructions", async () => {
  const options = { scopes: [...READ_SCOPES, ...WRITE_SCOPES], capabilities: ALL_CAPABILITIES, hooks: true };
  const init = await rpc(options, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fixture", version: "1" } });
  const instructions = init.instructions as string;
  assert.ok(instructions.includes(DATA_NOT_INSTRUCTIONS));
  assert.equal(instructions.split(DATA_NOT_INSTRUCTIONS).length, 2, "said once");
  const tools = await listed(options);
  const food = tools.find((tool) => tool.name === "get_food_log")!;
  assert.ok(food.description.endsWith(READ_RESULT_IS_DATA));
  for (const tool of tools) {
    const kind = assistantToolsFor("mcp").find((t) => t.name === tool.name)!.kind;
    if (kind === "read" && tool.name !== "describe_change_commands")
      assert.equal(tool.description.split(READ_RESULT_IS_DATA).length, 2, tool.name);
  }
});

test("a tool is listed only when discovery advertises its capability and the grant holds its scopes", async () => {
  // Reads only: no preview or apply tool, whatever the capabilities.
  const reads = await listed({ scopes: [...READ_SCOPES], capabilities: ALL_CAPABILITIES, hooks: true });
  assert.ok(!names(reads).some((n) => /preview|propose|apply/.test(n)));
  assert.ok(names(reads).includes("get_health_summary"));
  // Backend not live yet: health, programs and the changeset tools stay hidden.
  const legacy = await listed({ scopes: [...READ_SCOPES, ...WRITE_SCOPES], capabilities: ["profile_read_v1", "weight_read_v1", "planner_read_v1", "planner_changes_v1"], hooks: true });
  assert.deepEqual(names(legacy), ["apply_training_plan_changes", "find_plan_exercises", "get_my_profile", "get_planned_workout", "get_training_plan", "get_weight_history", "preview_training_plan_changes"]);
  // Capability without scope stays hidden too.
  const noHealth = await listed({ scopes: [...BASE_READ_SCOPES], capabilities: ALL_CAPABILITIES });
  assert.ok(!names(noHealth).some((n) => n.includes("health")));
  // One write domain is enough for the changeset tools; their security scopes are only the held domains.
  const weight = await listed({ scopes: [...BASE_READ_SCOPES, "weight:write"], capabilities: ALL_CAPABILITIES, hooks: true });
  assert.ok(names(weight).includes("propose_changes") && names(weight).includes("apply_changes"));
  assert.ok(!names(weight).includes("preview_training_plan_changes"));
  assert.deepEqual(weight.find((t) => t.name === "propose_changes")!._meta!.securitySchemes[0]!.scopes, ["weight:write", "weight:read"]);
  // Without the website's approval hooks no write tool is offered.
  assert.ok(!names(await listed({ scopes: [...READ_SCOPES, ...WRITE_SCOPES], capabilities: ALL_CAPABILITIES })).some((n) => /preview|propose|apply/.test(n)));
});

test("changesets: propose returns a bounded summary and review URL, apply needs the athlete's signed approval", async (t) => {
  const { c, store, keys, token, identity, signing } = await setup(t);
  const secret = "PRIVATE-BEFORE-VALUE-MARKER";
  let preview: Record<string, unknown> | undefined;
  let conflict = false;
  let applies = 0;
  const seen: { path: string; approved?: unknown; body: Record<string, unknown> }[] = [];
  fakeApi(t, c, signing, {
    capabilities: ["profile_read_v1", "weight_read_v1", "changes_v1"],
    onChange: (path, body, claims) => {
      seen.push({ path, approved: claims.approved_preview_id, body });
      if (path === "/api/v1/changes/preview") {
        preview = {
          status: "preview", preview_id: randomUUID(), expires_at: new Date(Date.now() + 900000).toISOString(), summary: body.summary ?? null,
          changes: (body.changes as { domain: string; command: string; expected_version: number; entity_id?: string }[]).map((change, index) => ({
            index, domain: change.domain, command: change.command, entity_type: "weight_entry", entity_id: change.entity_id ?? randomUUID(),
            expected_version: change.expected_version, before: { weight_kg: 81.2, note: secret }, after: { weight_kg: 80.2, note: secret }, effects: [],
          })),
        };
        return Response.json(preview);
      }
      if (path === "/api/v1/changes/apply") {
        if (claims.approved_preview_id !== body.preview_id) return Response.json({ error: { code: "approval_required", failure_kind: "permanent", request_id: randomUUID() } }, { status: 403 });
        if (conflict) return Response.json({ error: { code: "change_conflict", failure_kind: "permanent", request_id: randomUUID(), index: 0 } }, { status: 409 });
        applies++;
        return Response.json({ status: "applied", preview_id: body.preview_id, duplicate: applies > 1, effects: [{ domain: "weight", entity_type: "weight_entry", id: randomUUID(), version: 4, deleted: false }] });
      }
      return Response.json({ error: { code: "not_found", failure_kind: "permanent", request_id: randomUUID() } }, { status: 404 });
    },
  });
  const connection = { id: randomUUID(), owner: accountA, identity, clientId: "chatgpt", permissions: [...BASE_READ_SCOPES, "weight:write" as const], createdAt: NOW() - 5, revoked: false };
  assert.equal(await store.bind(connection), true);
  const runtime = createRuntime(c, store, keys);
  const endpoint = createEndpoint(runtime.deployment);
  const bearer = await token({ azp: "chatgpt" });
  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    const response = await endpoint(new Request(c.origin + "/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer " + bearer, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }));
    return { response, body: response.status === 200 ? parse(await response.text()) : null };
  };
  const call = async (name: string, args: unknown) => (await rpc("tools/call", { name, arguments: args })).body!.result as { isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] };
  const listedNames = names(((await rpc("tools/list")).body!.result as { tools: { name: string }[] }).tools);
  assert.ok(listedNames.includes("propose_changes") && listedNames.includes("apply_changes"));
  assert.ok(!listedNames.includes("preview_training_plan_changes"));
  const proposal = { request_id: randomUUID(), summary: "Fix Tuesday's weigh-in", changes: [{ domain: "weight", command: "update_weight_entry", entity_id: randomUUID(), expected_version: 3, payload: { weight_kg: 80.2 } }] };
  // The model learns command names and payload schemas from the contract, for held domains only.
  assert.ok(listedNames.includes("describe_change_commands"));
  const described = await call("describe_change_commands", { domain: "weight" });
  assert.notEqual(described.isError, true, JSON.stringify(described));
  assert.equal(described.structuredContent!.domain, "weight");
  assert.ok((described.structuredContent!.commands as { name: string }[]).some((command) => command.name === "update_weight_entry"));
  const undescribed = (await rpc("tools/call", { name: "describe_change_commands", arguments: { domain: "nutrition" } })).response;
  assert.equal(undescribed.status, 403);
  assert.match(undescribed.headers.get("www-authenticate") ?? "", /insufficient_scope", scope="nutrition:write nutrition:read"/);
  assert.equal(seen.length, 0);
  assert.equal((await call("propose_changes", { ...proposal, changes: [{ ...proposal.changes[0]!, command: "update_entry" }] })).isError, true);
  const proposed = await call("propose_changes", proposal);
  assert.notEqual(proposed.isError, true, JSON.stringify(proposed));
  const result = proposed.structuredContent!;
  assert.equal(result.approval_required, true);
  assert.equal(result.change_count, 1);
  assert.equal(result.preview_id, preview!.preview_id);
  assert.equal(result.review_url, "https://saker.example/connect-ai/review/" + preview!.preview_id + "?connection=" + connection.id);
  assert.ok(!JSON.stringify(proposed).includes(secret));
  assert.ok(!JSON.stringify(proposed).includes("80.2"));
  assert.equal(seen[0]!.approved, undefined);
  const saved = (await store.preview(connection.id, preview!.preview_id as string)) as StoredPreview;
  assert.ok(isChangesetPreview(saved));
  assert.equal(saved.changes[0]!.before!.note, secret); // Full detail stays on the encrypted review page only.
  // A domain the grant lacks is an OAuth scope challenge before any API call.
  const before = seen.length;
  const { response: denied } = await rpc("tools/call", { name: "propose_changes", arguments: { ...proposal, request_id: randomUUID(), changes: [{ ...proposal.changes[0], domain: "workouts" }] } });
  assert.equal(denied.status, 403);
  assert.match(denied.headers.get("www-authenticate") ?? "", /insufficient_scope", scope="workouts:write workouts:read"/);
  assert.equal(seen.length, before);
  // No approval yet: apply never reaches the backend.
  let applied = await call("apply_changes", { preview_id: preview!.preview_id });
  assert.equal(applied.structuredContent!.status, "approval_required");
  assert.equal(applies, 0);
  assert.equal(seen.filter((s) => s.path.endsWith("/apply")).length, 0);
  assert.equal((await call("apply_changes", { preview_id: preview!.preview_id, approved: true })).isError, true);
  assert.equal(await store.approve(connection, saved), true);
  conflict = true;
  applied = await call("apply_changes", { preview_id: preview!.preview_id });
  assert.equal(applied.isError, true);
  assert.match(applied.content[0]!.text, /Change 0 \(zero-based\)/);
  conflict = false;
  applied = await call("apply_changes", { preview_id: preview!.preview_id });
  assert.equal(applied.structuredContent!.status, "applied");
  assert.equal(applied.structuredContent!.effect_count, 1);
  assert.ok(!JSON.stringify(applied).includes(secret));
  const applyCall = seen.filter((s) => s.path === "/api/v1/changes/apply").at(-1)!;
  assert.equal(applyCall.approved, preview!.preview_id);
  assert.deepEqual(applyCall.body, { preview_id: preview!.preview_id });
  assert.equal((await call("apply_changes", { preview_id: preview!.preview_id })).structuredContent!.duplicate, true);
  // An approval for one connection is not authority for another client of the same identity.
  assert.equal(await store.approved({ ...connection, clientId: "inspector" }, preview!.preview_id as string), false);
  await store.revoke(connection.id, accountA);
  assert.equal((await rpc("tools/call", { name: "apply_changes", arguments: { preview_id: preview!.preview_id } })).response.status, 401);
});

test("a backend preview that adds unrequested domains is never saved for approval", async (t) => {
  const { c, store, keys, token, identity, signing } = await setup(t);
  fakeApi(t, c, signing, {
    capabilities: ["profile_read_v1", "changes_v1"],
    onChange: () => Response.json({ status: "preview", preview_id: randomUUID(), expires_at: new Date(Date.now() + 900000).toISOString(), changes: [{ index: 0, domain: "planner", command: "move", entity_type: "planned_workout", entity_id: randomUUID(), expected_version: 1, before: {}, after: {} }] }),
  });
  const connection = { id: randomUUID(), owner: accountA, identity, clientId: "chatgpt", permissions: [...BASE_READ_SCOPES, "weight:write" as const], createdAt: NOW() - 5, revoked: false };
  assert.equal(await store.bind(connection), true);
  const endpoint = createEndpoint(createRuntime(c, store, keys).deployment);
  const response = await endpoint(new Request(c.origin + "/mcp", {
    method: "POST",
    headers: { Authorization: "Bearer " + (await token({ azp: "chatgpt" })), "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "propose_changes", arguments: { request_id: randomUUID(), changes: [{ domain: "weight", command: "create_weight_entry", expected_version: 0, payload: { weight_kg: 80, logged_at: "2026-11-07T07:00:00Z" } }] } } }),
  }));
  const result = parse(await response.text()).result as { isError?: boolean };
  assert.equal(result.isError, true);
  assert.equal(await store.command(["SCARD", store.key("content", connection.id)]), 0);
});

test("a program with nutrition targets needs permission for nutrition, and the assistant is told so", async () => {
  const targets = { nutrition_targets: [{ calorie_target: 2400 }] };
  const program = (payload: unknown) => ({ changes: [{ domain: "programs", command: "create_program", expected_version: 0, payload }] });
  const planner = ["planner:read", "planner:write"];
  const both = ["nutrition:read", "nutrition:write", ...planner];
  assert.deepEqual([...requiredScopes("propose_changes", program({ name: "Base" }))].sort(), planner);
  assert.deepEqual([...requiredScopes("propose_changes", program({ nutrition_targets: null }))].sort(), planner);
  assert.deepEqual([...requiredScopes("propose_changes", program(targets))].sort(), both);
  assert.deepEqual([...requiredScopes("propose_changes", program(null))].sort(), planner);
  // The saved preview is checked again before the athlete approves and before it is applied.
  assert.deepEqual(changesetScopes([{ domain: "programs", after: targets }]).sort(), both);
  assert.deepEqual(changesetScopes([{ domain: "programs", after: { nutrition_targets: null } }]).sort(), planner);
  const caller = { scopes: [...BASE_READ_SCOPES, "planner:write"] as SakerScope[], capabilities: ALL_CAPABILITIES, hooks: true };
  const described = JSON.stringify(await rpc(caller, "tools/call", { name: "describe_change_commands", arguments: { domain: "programs" } }));
  assert.match(described, /It needs permission to change nutrition; without it, leave nutrition_targets out/);
  const refused = await rpc(caller, "tools/call", { name: "propose_changes", arguments: { request_id: randomUUID(), ...program(targets) } });
  assert.equal(refused.isError, true); // BASE_READ_SCOPES has nutrition:read, never nutrition:write.
});

test("the training context holds goals only for data the token may read", async (t) => {
  const context = { time_zone: "UTC", weight_goal: { target_weight_kg: 75 }, nutrition_targets: { mode: "static" } };
  t.mock.method(globalThis, "fetch", async () => Response.json(context));
  const read = async (scopes: SakerScope[]) => {
    const result = await rpc({ scopes, capabilities: ALL_CAPABILITIES, live: true }, "tools/call", { name: "get_training_context", arguments: {} });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result.structuredContent;
  };
  assert.deepEqual(await read(["profile:read"]), { time_zone: "UTC", weight_goal: null, nutrition_targets: null });
  assert.deepEqual(await read(["profile:read", "weight:read"]), { ...context, nutrition_targets: null });
  assert.deepEqual(await read(["profile:read", "weight:read", "nutrition:read"]), context);
});
