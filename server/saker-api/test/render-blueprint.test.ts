import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'node:test';
import { parseDocument } from 'yaml';

const repositoryRoot = fileURLToPath(new URL('../../..', import.meta.url));

interface RenderBlueprint {
  readonly services: readonly Record<string, unknown>[];
}

interface RenderEnvironmentVariable {
  readonly key: string;
  readonly sync?: boolean;
  readonly value?: string;
}

void describe('Saker Cloud Render Blueprint', () => {
  void test('packages the reviewed API in the selected region behind green checks', async () => {
    const service = onlyService(await loadBlueprint());

    assert.equal(service.type, 'web');
    assert.equal(service.name, 'saker-cloud-api');
    assert.equal(service.runtime, 'docker');
    assert.equal(service.plan, 'starter');
    assert.equal(service.region, 'ohio');
    assert.equal(service.numInstances, 1);
    assert.equal(service.rootDir, 'server/saker-api');
    assert.equal(service.dockerfilePath, './Dockerfile');
    assert.equal(service.dockerContext, '.');
    assert.equal(service.autoDeployTrigger, 'checksPass');
    assert.equal(service.healthCheckPath, '/healthz');
    assert.equal(service.maxShutdownDelaySeconds, 60);
    assert.equal(service.renderSubdomainPolicy, 'disabled');
    assert.deepEqual(service.domains, ['api.saker.fit']);
  });

  void test('starts dark and requires deployment-specific values at creation', async () => {
    const service = onlyService(await loadBlueprint());
    const variables = new Map(
      (service.envVars as readonly RenderEnvironmentVariable[]).map(
        (variable) => [variable.key, variable] as const,
      ),
    );

    assert.equal(variables.get('SAKER_SYNC_STORE')?.value, 'unavailable');
    assert.equal(variables.get('SAKER_TRUST_PROXY_CIDRS')?.value, 'none');
    assert.equal(variables.has('SAKER_TRUST_PROXY_MODE'), false);
    assert.equal(variables.has('SAKER_SYNC_CANARY_SUBJECTS'), false);
    assert.equal('preDeployCommand' in service, false);

    assert.equal(
      variables.get('SAKER_CANONICAL_ORIGIN')?.value,
      'https://saker.fit',
    );
    assert.equal(
      variables.get('SAKER_API_BASE_URI')?.value,
      'https://api.saker.fit/api/v1',
    );

    for (const key of [
      'SAKER_INSTANCE_ID',
      'SAKER_AUTH_ISSUER',
      'SAKER_SUPABASE_PUBLISHABLE_KEY',
      'SAKER_SUPABASE_REST_URL',
    ]) {
      const variable = variables.get(key);
      if (variable === undefined) assert.fail(`Missing ${key}.`);
      assert.equal(variable.sync, false);
      assert.equal(variable.value, undefined);
    }
  });
});

async function loadBlueprint(): Promise<RenderBlueprint> {
  const source = await readFile(`${repositoryRoot}/render.yaml`, 'utf8');
  const document = parseDocument(source, { strict: true, uniqueKeys: true });
  assert.deepEqual(
    document.errors,
    [],
    document.errors.map((error) => error.message).join('\n'),
  );
  const blueprint = document.toJS() as RenderBlueprint;
  assert.deepEqual(Object.keys(blueprint), ['services']);
  return blueprint;
}

function onlyService(blueprint: RenderBlueprint): Record<string, unknown> {
  assert.equal(blueprint.services.length, 1);
  const [service] = blueprint.services;
  assert.ok(service);
  return service;
}
