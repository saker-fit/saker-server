import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { test } from 'node:test';
import {
  signFederationRequest,
  type FederationHttpRequest,
} from '../src/federation-http-signatures.js';
import { verifyFederationRelationshipDelivery } from '../src/federation-inbound.js';

void test('real HTTP raw fields and bytes verify exact loopback target and scoped relationship hash', async () => {
  const pair = generateKeyPairSync('ed25519');
  const senderOrigin = 'http://127.0.0.1:59999';
  const sender = `${senderOrigin}/federation/actors/11111111-1111-4111-8111-111111111111`;
  const keyId = `${sender}#main-key`;
  const now = Math.floor(Date.now() / 1000);
  let receiverOrigin = '';
  let recipient = '';
  let received = 0;
  const admitted = {
    actorId: sender,
    expectedActorId: sender,
    keyOwner: sender,
    keyId,
    publicKey: pair.publicKey,
  };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const headers: [string, string][] = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        headers.push([req.rawHeaders[i] ?? '', req.rawHeaders[i + 1] ?? '']);
      try {
        const delivery = verifyFederationRelationshipDelivery(
          {
            method: req.method ?? '',
            targetUri: receiverOrigin + (req.url ?? ''),
            authority: new URL(receiverOrigin).host,
            headers,
            rawBody: Buffer.concat(chunks),
          },
          admitted,
          recipient,
          now,
          { origins: [senderOrigin, receiverOrigin] },
        );
        assert.equal(delivery.command.activity.actor, sender);
        assert.equal(delivery.command.recipientActor, recipient);
        assert.equal(
          delivery.command.sha256,
          createHash('sha256').update(Buffer.concat(chunks)).digest('hex'),
        );
        assert.equal(
          delivery.keySha256,
          createHash('sha256')
            .update(pair.publicKey.export({ type: 'spki', format: 'der' }))
            .digest('hex'),
        );
        received++;
        res.writeHead(202);
        res.end();
      } catch {
        res.writeHead(400);
        res.end();
      }
    });
  });
  for (let port = 58000; port < 59000; port++) {
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
      receiverOrigin = `http://127.0.0.1:${String(port)}`;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    } finally {
      server.removeAllListeners('error');
    }
  }
  assert(receiverOrigin);
  recipient = `${receiverOrigin}/federation/actors/22222222-2222-4222-8222-222222222222`;
  const rawBody = Buffer.from(
    JSON.stringify({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: `${senderOrigin}/federation/activities/33333333-3333-4333-8333-333333333333`,
      type: 'Follow',
      actor: sender,
      object: recipient,
      to: [recipient],
    }),
  );
  const unsigned: FederationHttpRequest = {
    method: 'POST',
    targetUri: `${recipient}/inbox`,
    authority: new URL(receiverOrigin).host,
    headers: [['content-type', 'application/activity+json']],
    rawBody,
  };
  const signing = {
    keyId,
    privateKey: pair.privateKey,
    created: now,
    expires: now + 300,
    nonce: 'synthetic-transport-nonce-0001',
  };
  try {
    assert.throws(() => signFederationRequest(unsigned, signing, now));
    assert.throws(() =>
      signFederationRequest(unsigned, signing, now, {
        origins: [senderOrigin, 'http://localhost:58000'],
      }),
    );
    const headers = Object.fromEntries([
      ...unsigned.headers,
      ...signFederationRequest(unsigned, signing, now, {
        origins: [senderOrigin, receiverOrigin],
      }),
    ]);
    const send = (body: Buffer) =>
      new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          unsigned.targetUri,
          { method: 'POST', headers, agent: false },
          (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          },
        );
        req.on('error', reject);
        req.end(body);
      });
    assert.equal(await send(rawBody), 202);
    assert.equal(await send(Buffer.concat([rawBody, Buffer.from(' ')])), 400);
    assert.equal(received, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
