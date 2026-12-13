import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, rmdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("../../", import.meta.url));
const runner = join(root, "scripts", "connect-ai-acceptance.mjs");

for (const status of [401, 403, 503, "network", "rpc401", "rpc403"] as const) {
  test(`live acceptance distinguishes ${status} from a successful revocation`, () => {
    const directory = mkdtempSync(join(tmpdir(), "saker-acceptance-"));
    const preload = join(directory, "fetch.mjs");
    const evidence = join(directory, "evidence.local");
    try {
      writeFileSync(preload, `
        globalThis.fetch = async (url, init) => {
          if (String(url) !== 'https://acceptance.invalid/mcp') throw new Error('Unexpected destination');
          if (process.env.ACCEPTANCE_FIXTURE_STATUS === 'network') throw new Error('DO_NOT_LOG_ACCEPTANCE_BODY');
          if (process.env.ACCEPTANCE_FIXTURE_STATUS.startsWith('rpc')) {
            const request = JSON.parse(init.body);
            return new Response(JSON.stringify({
              jsonrpc: '2.0', id: request.id,
              error: {code: -32603, message: 'DO_NOT_LOG_ACCEPTANCE_BODY',
                data: {status: Number(process.env.ACCEPTANCE_FIXTURE_STATUS.slice(3))}}
            }), {status: 200, headers: {'content-type': 'application/json'}});
          }
          return new Response('DO_NOT_LOG_ACCEPTANCE_BODY', {
            status: Number(process.env.ACCEPTANCE_FIXTURE_STATUS),
            headers: {'content-type': 'text/plain'}
          });
        };
      `);
      const result = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, runner, "revoked"], {
        cwd: root,
        env: {
          ...process.env,
          CONNECT_AI_ACCEPTANCE_MCP_URL: "https://acceptance.invalid/mcp",
          CONNECT_AI_ACCEPTANCE_TOKEN: "DO_NOT_LOG_ACCEPTANCE_TOKEN",
          CONNECT_AI_ACCEPTANCE_EVIDENCE: evidence,
          ACCEPTANCE_FIXTURE_STATUS: String(status),
        },
        encoding: "utf8",
        timeout: 15000,
      });
      assert.ifError(result.error);
      const expectedDenial = status === 401 || status === 403;
      assert.equal(result.status, expectedDenial ? 0 : 1);
      assert.doesNotMatch(result.stdout + result.stderr, /DO_NOT_LOG_ACCEPTANCE/);
      assert.equal(existsSync(evidence), expectedDenial);
      if (expectedDenial) {
        const report = JSON.parse(readFileSync(evidence, "utf8"));
        assert.equal(report.http_status, status);
        assert.deepEqual(report.checks, [{ name: "same credential rejected after revocation", passed: true }]);
      }
    } finally {
      rmSync(preload, { force: true });
      rmSync(evidence, { force: true });
      rmdirSync(directory);
    }
  });
}
