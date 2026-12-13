import test from "node:test";
import assert from "node:assert/strict";
import { readMutationJson, requireMutationOrigin, MutationRequestError } from "../../lib/security/mutations.ts";
test("cookie mutation requests reject sibling origins, encodings, malformed and excessive streamed bodies", async () => {
  const make = (body: string, extra: Record<string,string> = {}) => new Request("https://app.saker.fit/api/action", { method: "POST", body, headers: { origin: "https://app.saker.fit", "content-type": "application/json", ...extra } });
  assert.throws(() => requireMutationOrigin(make("{}", { origin: "https://saker.fit" })), (error) => error instanceof MutationRequestError && error.status === 403);
  await assert.rejects(readMutationJson(make("{}", { "content-encoding": "gzip" })), (error) => error instanceof MutationRequestError && error.status === 415);
  await assert.rejects(readMutationJson(make("{")), (error) => error instanceof MutationRequestError && error.status === 400);
  await assert.rejects(readMutationJson(make(JSON.stringify({ text: "a".repeat(200) })), 50), (error) => error instanceof MutationRequestError && error.status === 413);
  assert.deepEqual(await readMutationJson(make('{"force":false}')), { force: false });
});
