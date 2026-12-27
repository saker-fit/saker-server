import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiRequestGate, maximumAiRequestBytes } from '../src/hosted-ai.js';
import {
  CallerLookups,
  HourlyShare,
  UnknownCallerLimit,
} from '../src/load-limits.js';

const mebibyte = 1024 * 1024;

void test('one account cannot spend the budget all accounts share', () => {
  let clock = 0;
  const share = new HourlyShare(2, () => clock, 2);
  assert.equal(share.tryTake('a'), true);
  assert.equal(share.tryTake('a'), true);
  assert.equal(share.tryTake('a'), false);
  assert.equal(share.tryTake('b'), true);
  clock += 3_600_000;
  assert.equal(share.tryTake('a'), true);
});

void test('ids nobody has share one hourly limit', () => {
  let clock = 0;
  const limit = new UnknownCallerLimit(2, () => clock);
  limit.check();
  limit.check();
  assert.throws(
    () => {
      limit.check();
    },
    { statusCode: 429, code: 'rate_limited' },
  );
  clock += 3_600_000;
  limit.check();
});

void test('made-up ids are looked up one at a time and never shut out real ones', async () => {
  const lookups = new CallerLookups(50, 2);
  for (let i = 0; i < 5000; i++)
    assert.equal(
      await lookups.find(`made-up-${String(i)}`, () => Promise.resolve(null)),
      null,
    );
  // Real, and not seen before.
  assert.equal(
    await lookups.find('real', () => Promise.resolve('user')),
    'user',
  );

  // One stuck lookup: other unknown ids wait their turn, then are told to come back.
  let finish = (): void => undefined;
  const stuck = lookups.find(
    'stuck',
    () =>
      new Promise<null>((resolve) => {
        finish = () => {
          resolve(null);
        };
      }),
  );
  let asked = 0;
  const other = () => {
    asked += 1;
    return Promise.resolve(null);
  };
  const refused = { statusCode: 429, code: 'rate_limited' };
  const waiting = [lookups.find('b', other), lookups.find('c', other)];
  await assert.rejects(lookups.find('d', other), refused);
  // The id that worked before is not held up.
  assert.equal(
    await lookups.find('real', () => Promise.resolve('user')),
    'user',
  );
  for (const one of waiting) await assert.rejects(one, refused);
  assert.equal(asked, 0);
  finish();
  await stuck;
  // A failed lookup makes room again.
  await assert.rejects(
    lookups.find('e', () => Promise.reject(new Error('db down'))),
    /db down/,
  );
  assert.equal(await lookups.find('f', other), null);
});

void test('AI bodies in memory are bounded for one account and for everyone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = new AiRequestGate();
  const small = await Promise.all(
    [1, 2, 3, 4].map(() => gate.enter('a', mebibyte)),
  );
  await assert.rejects(gate.enter('a', 1), {
    statusCode: 429,
    code: 'ai_requests_in_progress',
  });
  for (const leave of small) leave();

  const a = await gate.enter('a', maximumAiRequestBytes);
  await assert.rejects(gate.enter('a', 1), { statusCode: 429 });
  const b = await gate.enter('b', maximumAiRequestBytes);
  // Full: the next account waits for room, and is told to come back if none is made.
  const waited = gate.enter('c', mebibyte);
  a();
  const c = await waited;
  c();
  const a2 = await gate.enter('a', maximumAiRequestBytes);
  const refused = assert.rejects(gate.enter('c', mebibyte), {
    statusCode: 503,
    code: 'ai_busy',
  });
  t.mock.timers.tick(10_000);
  await refused;
  a2();
  b();
  (await gate.enter('c', maximumAiRequestBytes))();
});
