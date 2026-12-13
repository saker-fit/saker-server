import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import Fastify, { type FastifyInstance } from 'fastify';

import {
  fullResyncRequiredResponseSchema,
  snapshotResponseSchema,
  snapshotSchema,
} from '../src/schemas.js';

const deviceId = '0198b7f6-4d2a-7a8b-8c9d-001122334455';
const serverTime = '2026-08-26T00:00:00.000Z';

void describe('opaque token schema parity', () => {
  const apps: FastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map(async (app) => app.close()));
  });

  void test('request and response schemas accept non-whitespace opaque tokens', async () => {
    const app = await makeSchemaApp();
    apps.push(app);

    for (const token of ['x', 'opaque-token_123', 'x'.repeat(4096)]) {
      const responses = await validateTokenEverywhere(app, token);
      responses.forEach((response) =>
        assert.equal(response.statusCode, 200, response.body),
      );
    }
  });

  void test('request and response schemas reject whitespace and control tokens', async () => {
    const app = await makeSchemaApp();
    apps.push(app);

    for (const token of [
      'has space',
      'has\ttab',
      'line\nbreak',
      'non-breaking\u00a0space',
      '\u0001control',
      'delete\u007f',
    ]) {
      const responses = await validateTokenEverywhere(app, token);
      responses.forEach((response) =>
        assert.equal(
          response.statusCode,
          400,
          JSON.stringify({
            body: response.body,
            token: JSON.stringify(token),
          }),
        ),
      );
    }
  });

  void test('request and response schemas reject empty and oversized tokens', async () => {
    const app = await makeSchemaApp();
    apps.push(app);

    for (const token of ['', 'x'.repeat(4097)]) {
      const responses = await validateTokenEverywhere(app, token);
      responses.forEach((response) =>
        assert.equal(response.statusCode, 400, response.body),
      );
    }
  });
});

async function makeSchemaApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.post(
    '/full-resync-reply',
    { schema: { body: fullResyncRequiredResponseSchema } },
    () => ({ accepted: true }),
  );
  app.post(
    '/snapshot-reply',
    { schema: { body: snapshotResponseSchema } },
    () => ({ accepted: true }),
  );
  app.post(
    '/snapshot-request',
    { schema: { body: snapshotSchema.body } },
    () => ({ accepted: true }),
  );
  await app.ready();
  return app;
}

async function validateTokenEverywhere(app: FastifyInstance, token: string) {
  return Promise.all([
    app.inject({
      method: 'POST',
      payload: fullResyncReply(token),
      url: '/full-resync-reply',
    }),
    app.inject({
      method: 'POST',
      payload: snapshotReply(token),
      url: '/snapshot-reply',
    }),
    app.inject({
      method: 'POST',
      payload: snapshotRequest(token, 'valid-page-token'),
      url: '/snapshot-request',
    }),
    app.inject({
      method: 'POST',
      payload: snapshotRequest('valid-resync-token', token),
      url: '/snapshot-request',
    }),
  ]);
}

function fullResyncReply(token: string) {
  return {
    domain: 'weight',
    expires_at: '2026-08-26T00:15:00.000Z',
    pull_status: 'full_resync_required',
    reason_code: 'cursor_expired',
    resync_token: token,
    server_time: serverTime,
    snapshot_cursor: 20,
  };
}

function snapshotReply(token: string) {
  return {
    domain: 'weight',
    has_more: true,
    next_page_token: token,
    records: [],
    server_time: serverTime,
    snapshot_cursor: 20,
  };
}

function snapshotRequest(resyncToken: string, pageToken: string) {
  return {
    client_version: 1,
    device_id: deviceId,
    domain: 'weight',
    limit: 200,
    page_token: pageToken,
    protocol_version: 1,
    resync_token: resyncToken,
    snapshot_cursor: 20,
  };
}
