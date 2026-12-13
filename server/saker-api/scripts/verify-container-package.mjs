/* global AbortSignal, URL, fetch, process, setTimeout */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const nonce = randomUUID();
const image = `saker-api-container-check:${nonce}`;
const container = `saker-api-container-check-${nonce}`;

let imageCreated = false;
let containerCreated = false;

try {
  runDocker(['info'], { quiet: true });
  runDocker(['build', '--pull=false', '--tag', image, '.'], {
    cwd: packageRoot,
  });
  imageCreated = true;

  const imageConfig = JSON.parse(
    runDocker(['image', 'inspect', image, '--format', '{{json .Config}}'], {
      quiet: true,
    }),
  );
  assert.equal(imageConfig.User, 'node');
  assert.deepEqual(imageConfig.Cmd, ['node', 'dist/src/index.js']);
  assert.equal(imageConfig.Env.includes('NODE_ENV=production'), true);
  assert.equal(
    imageConfig.Healthcheck.Test.join(' ').includes('/healthz'),
    true,
  );

  runDocker([
    'run',
    '--detach',
    '--name',
    container,
    '--publish',
    '127.0.0.1::3000',
    '--env',
    'SAKER_CANONICAL_ORIGIN=https://saker.fit',
    '--env',
    'SAKER_API_BASE_URI=https://api.saker.fit/api/v1',
    '--env',
    'SAKER_AUTH_ISSUER=https://project.supabase.co/auth/v1',
    '--env',
    'SAKER_INSTANCE_ID=99999999-8888-4777-8666-555555555555',
    '--env',
    'SAKER_SUPABASE_PUBLISHABLE_KEY=sb_publishable_container_check',
    '--env',
    'SAKER_SYNC_STORE=unavailable',
    '--env',
    'SAKER_TRUST_PROXY_CIDRS=none',
    image,
  ]);
  containerCreated = true;

  assert.equal(
    runDocker(['exec', container, 'node', '--version'], { quiet: true }),
    'v24.19.0',
  );
  assert.equal(
    runDocker(
      [
        'exec',
        container,
        'node',
        '-e',
        "const fs=require('node:fs');process.exit(fs.existsSync('/app/dist/src/index.js')&&!fs.existsSync('/app/src')&&!fs.existsSync('/app/test')?0:1)",
      ],
      { quiet: true },
    ),
    '',
  );

  const publishedAddress = runDocker(['port', container, '3000/tcp'], {
    quiet: true,
  });
  const port = publishedAddress.match(/127\.0\.0\.1:(\d+)/)?.[1];
  assert.ok(port, `Unexpected published port: ${publishedAddress}`);

  await waitForHealth(`http://127.0.0.1:${port}/healthz`);
  await verifyDarkRuntime(`http://127.0.0.1:${port}`);
  await waitForContainerHealth();
  process.stdout.write('Saker API container package verification passed.\n');
} finally {
  if (containerCreated) {
    runDocker(['rm', '--force', container], {
      allowFailure: true,
      quiet: true,
    });
  }
  if (imageCreated) {
    runDocker(['image', 'rm', '--force', image], {
      allowFailure: true,
      quiet: true,
    });
  }
}

async function verifyDarkRuntime(origin) {
  const readiness = await fetch(`${origin}/readyz`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(2_000),
  });
  assert.equal(readiness.status, 503);
  const readinessBody = await readiness.json();
  assert.equal(readinessBody.error?.code, 'sync_store_unavailable');
  assert.equal(readinessBody.error?.failure_kind, 'retryable_transport');

  const anonymousPull = await fetch(
    `${origin}/api/v1/sync/pull?device_id=018f0000-0000-7000-8000-000000000001&domain=weight&protocol_version=1&client_version=1&after_cursor=0&limit=1`,
    {
      redirect: 'manual',
      signal: AbortSignal.timeout(2_000),
    },
  );
  assert.equal(anonymousPull.status, 401);
  const anonymousBody = await anonymousPull.json();
  assert.equal(anonymousBody.error?.code, 'authentication_required');
  assert.equal(anonymousBody.error?.failure_kind, 'authentication_required');
}

async function waitForHealth(url) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) {
        assert.deepEqual(await response.json(), { status: 'ok' });
        return;
      }
    } catch {
      // The process may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('Timed out waiting for the container /healthz endpoint.');
}

async function waitForContainerHealth() {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const health = runDocker(
      [
        'inspect',
        '--format',
        '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}',
        container,
      ],
      { quiet: true },
    );
    if (health === 'healthy') return;
    if (health === 'unhealthy' || health === 'missing') {
      throw new Error(`Unexpected container health status: ${health}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('Timed out waiting for Docker health status.');
}

function runDocker(
  args,
  { allowFailure = false, cwd = packageRoot, quiet = false } = {},
) {
  const result = spawnSync('docker', args, {
    cwd,
    encoding: 'utf8',
    stdio: quiet ? 'pipe' : ['ignore', 'inherit', 'inherit'],
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    const detail = [result.stdout, result.stderr]
      .filter(Boolean)
      .map((value) => value.trim())
      .filter(Boolean)
      .join('\n');
    throw new Error(
      `docker ${args[0]} failed with status ${String(result.status)}${detail ? `:\n${detail}` : '.'}`,
    );
  }
  return result.stdout?.trim() ?? '';
}
