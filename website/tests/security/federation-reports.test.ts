import assert from "node:assert/strict";
import test from "node:test";

import {
  isFederationReportAction,
  normalizeFederationReport,
  readFederationReports,
} from "../../lib/admin/federation-reports.ts";

const base = {
  id: "11111111-1111-4111-8111-111111111111",
  target_type: "remote_post",
  target_id: "22222222-2222-4222-8222-222222222222",
  remote_comment_id: null,
  handle: "bobby@b.example.com",
  server: "b.example.com",
  reason: "harassment",
  reporter_user_id: "33333333-3333-4333-8333-333333333333",
  reporter_note: "not ok",
  snapshot: { title: "Leg day", caption: "<script>x</script>", image_urls: ["https://b.example.com/a.jpg"] },
  status: "open",
  resolution: null,
  server_blocked: false,
  resolved_at: null,
  created_at: "2026-12-10T06:00:00Z",
  open_reports_for_server: 2,
};

test("a post report keeps what the reporter saw, as text, and only counts pictures", () => {
  const report = normalizeFederationReport(base);
  assert.ok(report);
  assert.equal(report.handle, "bobby@b.example.com");
  assert.deepEqual(report.shownText, ["Leg day", "<script>x</script>"]);
  assert.equal(report.pictureCount, 1);
  assert.equal(report.openReportsForServer, 2);
  assert.equal(JSON.stringify(report).includes("a.jpg"), false);
});

test("a comment report shows the comment and the post's caption", () => {
  const report = normalizeFederationReport({
    ...base,
    target_type: "remote_comment",
    remote_comment_id: "c1",
    snapshot: { comment_body: "mean words", post_caption: "Leg day", comment_from: "reporter" },
  });
  assert.ok(report);
  assert.deepEqual(report.shownText, ["mean words", "On the post: Leg day"]);
  assert.equal(report.commentFrom, "reporter");
});

test("a comment report names the server that sent it", () => {
  const comment = {
    ...base,
    target_type: "remote_comment",
    remote_comment_id: "c1",
    handle: "bob@innocent.example",
    server: "sender.example",
    snapshot: { comment_body: "mean words", comment_from: "stored", post_server: "sender.example" },
  };
  const report = normalizeFederationReport(comment);
  assert.equal(report?.postServer, "sender.example");
  assert.equal(report?.server, "sender.example");
  // Before the database update, and for posts, there is nothing to name.
  assert.equal(normalizeFederationReport({ ...comment, snapshot: {} })?.postServer, null);
  assert.equal(normalizeFederationReport(base)?.postServer, null);
});

test("rows that are not reports from other servers are dropped", () => {
  assert.equal(normalizeFederationReport({ ...base, target_type: "post" }), null);
  assert.equal(normalizeFederationReport({ ...base, id: "" }), null);
});

test("only the three moderator actions are accepted", () => {
  assert.equal(isFederationReportAction("block_server"), true);
  assert.equal(isFederationReportAction("dismiss"), true);
  assert.equal(isFederationReportAction("delete_everything"), false);
});

test("a database without the update reads as missing, not as an error", async () => {
  const client = (code: string) => ({
    rpc: async () => ({ data: null, error: { code, message: "x" } }),
  });
  assert.deepEqual(await readFederationReports(client("PGRST202"), "open"), { kind: "missing" });
  assert.deepEqual(await readFederationReports(client("XX000"), "open"), { kind: "failed" });
  const ok = await readFederationReports({ rpc: async () => ({ data: [base, { id: "x" }], error: null }) }, "all");
  assert.equal(ok.kind, "ok");
  assert.equal(ok.kind === "ok" ? ok.reports.length : -1, 1);
});
