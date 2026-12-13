// Live semantic/MCP acceptance. Credentials come from the environment, never stdout.
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
class AcceptanceFailure extends Error {}
const mode = process.argv[2];
const required = (name) => {
  if (!process.env[name]) throw new AcceptanceFailure("Missing " + name);
  return process.env[name];
};
const endpoint = new URL(required("CONNECT_AI_ACCEPTANCE_MCP_URL"));
if (endpoint.protocol !== "https:" || endpoint.pathname !== "/mcp")
  throw new AcceptanceFailure("Use the configured HTTPS MCP URL");
const token = required("CONNECT_AI_ACCEPTANCE_TOKEN");
const client = new Client({ name: "saker-live-acceptance", version: "1.0.0" });
const report = {
  mode,
  date: new Date().toISOString(),
  endpoint: endpoint.href,
  checks: [],
};
const check = (name) => {
  report.checks.push({ name, passed: true });
  console.log("PASS " + name);
};
const call = async (name, args) => {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError || !result.structuredContent)
    throw new AcceptanceFailure(name + " failed (payload suppressed)");
  return result.structuredContent;
};
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .filter((k) => k !== "version")
            .sort()
            .map((k) => [k, canonical(value[k])]),
        )
      : value;
const digest = (value) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
const evidencePath =
  process.env.CONNECT_AI_ACCEPTANCE_EVIDENCE ?? "connect-ai-acceptance.local";
async function runAcceptance() {
  let transportStatus;
  try {
    try {
      await client.connect(
        new StreamableHTTPClientTransport(endpoint, {
          fetch: async (input, init) => {
            transportStatus = undefined;
            const response = await fetch(input, init);
            transportStatus = response.status;
            return response;
          },
          requestInit: { headers: { Authorization: "Bearer " + token } },
        }),
      );
    } catch {
      // Count only the actual HTTP rejection, never status fields in a JSON-RPC error.
      const status = transportStatus;
      if (mode === "revoked" && (status === 401 || status === 403)) {
        report.http_status = status;
        check("same credential rejected after revocation");
        writeFileSync(evidencePath, JSON.stringify(report, null, 2) + "\n");
        return;
      }
      throw new AcceptanceFailure(
        "MCP authentication failed; details suppressed",
      );
    }
    if (mode === "revoked")
      throw new AcceptanceFailure("Revoked credential still connects");
    const list = await client.listTools();
    for (const name of [
      "get_my_profile",
      "get_today_summary",
      "get_weight_history",
      "get_nutrition_summary",
      "list_workouts",
      "get_workout",
      "get_training_plan",
      "get_recovery_summary",
      "preview_training_plan_changes",
      "apply_training_plan_changes",
    ]) {
      if (!list.tools.some((x) => x.name === name))
        throw new AcceptanceFailure("Missing tool " + name);
    }
    check("tool discovery");
    if (mode === "read") {
      const from = required("CONNECT_AI_ACCEPTANCE_FROM"),
        to = required("CONNECT_AI_ACCEPTANCE_TO");
      await call("get_my_profile", {});
      check("profile");
      await call("get_today_summary", {
        timezone: required("CONNECT_AI_ACCEPTANCE_TIMEZONE"),
      });
      check("today");
      await call("get_weight_history", { from, to });
      check("weight");
      await call("get_nutrition_summary", { from, to });
      check("nutrition");
      const workouts = await call("list_workouts", { from, to });
      check("workout list");
      if (!workouts.items?.length)
        throw new AcceptanceFailure(
          "Test account needs a committed workout in this window",
        );
      await call("get_workout", { workout_id: workouts.items[0].id });
      check("workout detail");
      await call("get_training_plan", {
        from: from.slice(0, 10),
        to: to.slice(0, 10),
      });
      check("training plan");
      await call("get_recovery_summary", { from, to });
      check("recovery");
    } else if (mode === "preview") {
      const input = JSON.parse(
        readFileSync(required("CONNECT_AI_ACCEPTANCE_ACTIONS_FILE"), "utf8"),
      );
      // Caller supplies the request ID so network retries preserve operation identity.
      if (!input.request_id || !input.actions)
        throw new AcceptanceFailure("Expected backend PlanPreviewRequest JSON");
      const result = await call("preview_training_plan_changes", input);
      if (result.status !== "preview")
        throw new AcceptanceFailure(
          "Expected a new preview; use a fresh request_id for a new operation",
        );
      report.preview_id = result.preview_id;
      report.targets = result.actions.map((a, i) => ({
        id: a.id,
        removed: result.after[i] === null,
        expected: digest(result.after[i]),
      }));
      check("backend preview");
      console.log("Review and explicitly approve in Saker: " + result.review_url);
    } else if (mode === "apply") {
      const prior = JSON.parse(
        readFileSync(required("CONNECT_AI_ACCEPTANCE_PREVIEW_EVIDENCE"), "utf8"),
      );
      const result = await call("apply_training_plan_changes", {
        preview_id: prior.preview_id,
      });
      if (result.status !== "applied")
        throw new AcceptanceFailure(
          "Approve the exact preview in the Saker UI first",
        );
      check("approved apply");
      const again = await call("apply_training_plan_changes", {
        preview_id: prior.preview_id,
      });
      if (again.status !== "applied" || !again.duplicate)
        throw new AcceptanceFailure("Retry did not return a duplicate receipt");
      check("idempotent retry");
      for (const target of prior.targets) {
        if (target.removed) {
          const detail = await client.callTool({
            name: "get_planned_workout",
            arguments: { workout_id: target.id },
          });
          if (!detail.isError)
            throw new AcceptanceFailure("Removed target still available");
        } else {
          const detail = await call("get_planned_workout", {
            workout_id: target.id,
          });
          if (digest(detail) !== target.expected)
            throw new AcceptanceFailure(
              "Applied plan differs from approved preview",
            );
        }
      }
      check("semantic plan readback matches preview");
      console.log(
        "Also open Saker/Builder and verify the displayed dates/exercises/sets; record that observation separately.",
      );
    } else throw new AcceptanceFailure("Usage: read | preview | apply | revoked");
    writeFileSync(evidencePath, JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    console.error(
      error instanceof AcceptanceFailure
        ? error.message
        : "Acceptance failed; private details suppressed",
    );
    process.exitCode = 1;
  } finally {
    await client.close();
  }
}

await runAcceptance();
