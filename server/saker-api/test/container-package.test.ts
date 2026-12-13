import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

void describe('Saker API production container package', () => {
  void test('pins the toolchain and contains only locked production artifacts', async () => {
    const [dockerfile, packageJson] = await Promise.all([
      readFile(`${packageRoot}/Dockerfile`, 'utf8'),
      readFile(`${packageRoot}/package.json`, 'utf8'),
    ]);
    const manifest = JSON.parse(packageJson) as {
      engines: { node: string };
      packageManager: string;
    };

    assert.match(
      dockerfile,
      /^# syntax=docker\/dockerfile:1\.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e$/m,
    );
    assert.deepEqual(
      [...dockerfile.matchAll(/^FROM (\S+)/gm)].map((match) => match[1]),
      [
        'node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df',
        'node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df',
      ],
    );
    assert.equal(manifest.engines.node, '>=24.19.0 <25');
    assert.equal(manifest.packageManager, 'pnpm@11.19.0');
    assert.match(dockerfile, /corepack prepare pnpm@11\.19\.0 --activate/);
    assert.match(dockerfile, /pnpm install --frozen-lockfile/);
    assert.match(dockerfile, /pnpm prune --prod/);
    assert.match(dockerfile, /COPY --from=builder .*\/app\/node_modules/);
    assert.doesNotMatch(dockerfile, /COPY\s+\.\s+\./);
  });

  void test('runs unprivileged with an executable liveness check', async () => {
    const dockerfile = await readFile(`${packageRoot}/Dockerfile`, 'utf8');

    assert.match(dockerfile, /^USER node$/m);
    assert.match(dockerfile, /^ENV NODE_ENV=production$/m);
    assert.match(dockerfile, /^HEALTHCHECK .*\\$/m);
    assert.match(dockerfile, /127\.0\.0\.1.*\/healthz/);
    assert.match(dockerfile, /^STOPSIGNAL SIGTERM$/m);
    assert.match(dockerfile, /^CMD \["node", "dist\/src\/index\.js"\]$/m);
  });

  void test('uses a default-deny Docker build context', async () => {
    const dockerignore = await readFile(`${packageRoot}/.dockerignore`, 'utf8');
    const patterns = dockerignore
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean);

    assert.equal(patterns[0], '**');
    assert.deepEqual(patterns.slice(1), [
      '!package.json',
      '!pnpm-lock.yaml',
      '!pnpm-workspace.yaml',
      '!tsconfig.json',
      '!tsconfig.build.json',
      '!src/',
      '!src/**',
      '!client/',
      '!client/src/',
      '!client/src/**',
      '!client/tsconfig.json',
    ]);
    assert.equal(
      patterns.some((pattern) => /env|secret|credential/iu.test(pattern)),
      false,
    );
  });

  void test('probes the exact dark runtime boundary inside the built image', async () => {
    const verifier = await readFile(
      `${packageRoot}/scripts/verify-container-package.mjs`,
      'utf8',
    );

    assert.match(verifier, /SAKER_CANONICAL_ORIGIN=https:\/\/saker\.fit/);
    assert.match(
      verifier,
      /SAKER_API_BASE_URI=https:\/\/api\.saker\.fit\/api\/v1/,
    );
    assert.match(verifier, /SAKER_SYNC_STORE=unavailable/);
    assert.match(verifier, /SAKER_TRUST_PROXY_CIDRS=none/);
    assert.doesNotMatch(verifier, /SAKER_SYNC_CANARY_SUBJECTS=/);
    assert.match(verifier, /\/readyz/);
    assert.match(verifier, /sync_store_unavailable/);
    assert.match(verifier, /authentication_required/);
  });
});
