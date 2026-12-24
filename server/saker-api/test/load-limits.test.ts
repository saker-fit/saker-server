import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AiRequestGate, maximumAiRequestBytes } from '../src/hosted-ai.js';
import { HourlyShare, UnknownCallerLimit } from '../src/load-limits.js';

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

void test('made-up ids share one hourly limit; ids that worked are never held', () => {
  const limit = new UnknownCallerLimit(3, () => 0);
  limit.check('real');
  limit.learn('real');
  limit.check('made-up-1');
  limit.check('made-up-2');
  assert.throws(
    () => {
      limit.check('made-up-3');
    },
    { statusCode: 429, code: 'rate_limited' },
  );
  limit.check('real');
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
