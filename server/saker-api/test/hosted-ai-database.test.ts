// Opt-in: runs PgHostedAiStore against a disposable local Supabase database with migrations
// 20261121100000 and 20261121110000 applied, as the restricted saker_semantic role, from
// several sessions at once. Skipped unless SAKER_HOSTED_AI_TEST_DATABASE_URL names a local
// postgres URL (for example postgresql://postgres:postgres@127.0.0.1:54322/postgres).
// Reservations must commit to be seen across sessions, so this test writes real rows for
// four throwaway accounts and removes them (and its share of today's service total) at the end.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { PgHostedAiStore } from '../src/hosted-ai.js';

const url = process.env.SAKER_HOSTED_AI_TEST_DATABASE_URL;
const local =
  url !== undefined &&
  ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
const budget = 1_000_000_000;
const usage = (cost: number) => ({
  inputTokens: 10,
  outputTokens: 20,
  cacheReadTokens: 30,
  cacheWriteTokens: 40,
  costMicroUsd: cost,
});

void test(
  'the ledger functions reserve atomically, settle, tier, cap and erase',
  {
    skip: local
      ? false
      : 'SAKER_HOSTED_AI_TEST_DATABASE_URL is not a local URL',
  },
  async () => {
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    // Every API session runs as saker_semantic, as the restricted login would.
    const pool = new pg.Pool({
      connectionString: url,
      options: '-c role=saker_semantic',
      max: 6,
    });
    const store = new PgHostedAiStore(pool);
    const users = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const [a, b, c, d] = users as [string, string, string, string];
    const today = await admin.query<{ day: string }>(
      `select (now() at time zone 'UTC')::date::text as day`,
    );
    const day = today.rows[0]?.day ?? '';
    const before = await admin.query<{ cost: string; requests: number }>(
      `select cost_micro_usd::text as cost, request_count as requests
         from private.ai_global_daily_spend where day = $1::date`,
      [day],
    );
    const ledger = async (user: string) =>
      Number(
        (
          await admin.query<{ cost: string }>(
            `select coalesce(sum(cost_micro_usd), 0)::text as cost
               from private.ai_usage_ledger where user_id = $1`,
            [user],
          )
        ).rows[0]?.cost,
      );
    const seedMonth = (user: string, cost: number) =>
      admin.query(
        `insert into private.ai_usage_ledger(user_id, month, model, request_count, cost_micro_usd)
         values ($1, date_trunc('month', now() at time zone 'UTC')::date, 'claude-haiku-5-5', 1, $2)`,
        [user, cost],
      );
    try {
      await admin.query(
        `insert into auth.users(id, instance_id, aud, role, email, raw_app_meta_data,
           raw_user_meta_data, is_anonymous, created_at, updated_at)
         select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
                id::text || '@hosted-ai.invalid', '{}', '{}', false, now(), now()
           from unnest($1::uuid[]) as id`,
        [users],
      );

      // 1. Reserve, then settle the real fee; a released reservation costs nothing.
      const first = await store.reserve(a, 'claude-haiku-5-5', 9000, budget);
      assert.equal(first.status, 'reserved');
      assert.deepEqual(
        await store.settle(
          first.reservationId ?? '',
          a,
          'claude-haiku-5-5',
          usage(410),
        ),
        { tier: 'full', percentUsed: 0 },
      );
      assert.equal(await ledger(a), 410);
      const released = await store.reserve(a, 'claude-haiku-5-5', 9000, budget);
      assert.deepEqual(await store.release(released.reservationId ?? '', a), {
        tier: 'full',
        percentUsed: 0,
      });
      assert.equal(await ledger(a), 410);
      const open = await admin.query(
        'select 1 from private.ai_reservations where user_id = $1',
        [a],
      );
      assert.equal(open.rowCount, 0);

      // 2. Sonnet is refused after $2.00 of the month; Haiku still reserves.
      const big = await store.reserve(a, 'claude-haiku-5-5', 2_000_000, budget);
      await store.settle(
        big.reservationId ?? '',
        a,
        'claude-haiku-5-5',
        usage(2_000_000),
      );
      const sonnet = await store.reserve(a, 'claude-sonnet-5-5', 1000, budget);
      assert.equal(sonnet.status, 'allowance_sonnet_exhausted');
      assert.equal(sonnet.tier, 'haiku_only');
      assert.equal(sonnet.percentUsed, 100);
      const haiku = await store.reserve(a, 'claude-haiku-5-5', 1000, budget);
      assert.equal(haiku.status, 'reserved');
      await store.release(haiku.reservationId ?? '', a);

      // 3. Past the $3.00 ceiling (spent on earlier days): $0.05 a day, then exhausted.
      await seedMonth(b, 3_000_000);
      assert.deepEqual(await store.allowance(b), {
        tier: 'daily',
        percentUsed: 100,
      });
      const trickle = await store.reserve(
        b,
        'claude-haiku-5-5',
        40_000,
        budget,
      );
      assert.equal(trickle.status, 'reserved');
      await store.settle(
        trickle.reservationId ?? '',
        b,
        'claude-haiku-5-5',
        usage(40_000),
      );
      // $0.01 is left today: a $0.02 request is too large for it, not "exhausted".
      assert.equal(
        (await store.reserve(b, 'claude-haiku-5-5', 20_000, budget)).status,
        'allowance_request_too_large',
      );
      // Haiku still has room today, so Sonnet gets the Sonnet-specific refusal.
      assert.equal(
        (await store.reserve(b, 'claude-sonnet-5-5', 1000, budget)).status,
        'allowance_sonnet_exhausted',
      );
      const last = await store.reserve(b, 'claude-haiku-5-5', 10_000, budget);
      assert.equal(last.status, 'reserved');
      assert.deepEqual(
        await store.settle(
          last.reservationId ?? '',
          b,
          'claude-haiku-5-5',
          usage(10_000),
        ),
        { tier: 'exhausted', percentUsed: 100 },
      );
      assert.equal(
        (await store.reserve(b, 'claude-sonnet-5-5', 1000, budget)).status,
        'allowance_exhausted',
      );

      // 4. The global daily budget and the pause switch stop everyone.
      const globalSpend = await pool.query<{
        result: { cost_micro_usd: number; reserved_micro_usd: number };
      }>('select saker_semantic.ai_global_spend() as result');
      const spent =
        (globalSpend.rows[0]?.result.cost_micro_usd ?? 0) +
        (globalSpend.rows[0]?.result.reserved_micro_usd ?? 0);
      assert.equal(
        (await store.reserve(c, 'claude-haiku-5-5', 1000, spent + 500)).status,
        'service_budget_reached',
      );
      await admin.query('update private.ai_service_control set paused = true');
      try {
        assert.equal(
          (await store.reserve(c, 'claude-haiku-5-5', 1000, budget)).status,
          'service_paused',
        );
      } finally {
        await admin.query(
          'update private.ai_service_control set paused = false',
        );
      }

      // 5. Atomic under concurrency. Session A holds a reservation open; session B waits on
      //    the account lock, then sees A's reservation and is refused.
      await seedMonth(c, 1_900_000);
      const sessionA = await pool.connect();
      try {
        await sessionA.query('begin');
        const held = await sessionA.query<{ result: { status: string } }>(
          `select saker_semantic.ai_reserve($1::uuid, 'claude-sonnet-5-5', 60000, $2) as result`,
          [c, budget],
        );
        assert.equal(held.rows[0]?.result.status, 'reserved');
        let settledB = false;
        const sessionB = store
          .reserve(c, 'claude-sonnet-5-5', 60_000, budget)
          .finally(() => {
            settledB = true;
          });
        await new Promise((resolve) => setTimeout(resolve, 400));
        assert.equal(settledB, false, 'session B did not wait for the lock');
        await sessionA.query('commit');
        assert.equal((await sessionB).status, 'allowance_sonnet_exhausted');
      } finally {
        sessionA.release();
      }
      //    Six sessions race for $0.10 of room in $0.03 steps: exactly three win.
      await seedMonth(d, 1_900_000);
      const race = await Promise.all(
        Array.from({ length: 6 }, () =>
          store.reserve(d, 'claude-sonnet-5-5', 30_000, budget),
        ),
      );
      assert.equal(race.filter((r) => r.status === 'reserved').length, 3);
      assert.equal(
        race.filter((r) => r.status === 'allowance_sonnet_exhausted').length,
        3,
      );

      // 6. Reservations that never settle are charged at their worst case once they expire:
      //    the account's next reservation charges them, and they count until then.
      await admin.query(
        `update private.ai_reservations
            set created_at = now() - interval '20 minutes',
                expires_at = now() - interval '10 minutes'
          where user_id = $1`,
        [d],
      );
      const after = await store.reserve(d, 'claude-haiku-5-5', 30_000, budget);
      assert.equal(after.status, 'reserved');
      assert.equal(await ledger(d), 1_900_000 + 3 * 30_000);
      assert.equal(
        (await store.reserve(d, 'claude-sonnet-5-5', 30_000, budget)).status,
        'allowance_sonnet_exhausted',
      );

      // 7. Settling twice, or after the reservation was charged, records nothing more, so a
      //    retry is safe and a worst-case charge is never reduced.
      await store.settle(
        after.reservationId ?? '',
        d,
        'claude-haiku-5-5',
        usage(1234),
      );
      await store.settle(
        after.reservationId ?? '',
        d,
        'claude-haiku-5-5',
        usage(1234),
      );
      await store.settle(randomUUID(), d, 'claude-haiku-5-5', usage(99));
      assert.equal(await ledger(d), 1_990_000 + 1234);

      // 8. Erasing the account erases its ledger and daily rows; a request in flight keeps
      //    only its amount (no account id) and is still charged to the service day.
      const inFlight = await store.reserve(a, 'claude-haiku-5-5', 1000, budget);
      await admin.query(
        'delete from private.ai_reservations where user_id = any($1::uuid[]) and id <> $2::uuid',
        [users, inFlight.reservationId],
      );
      await admin.query('delete from auth.users where id = any($1::uuid[])', [
        users,
      ]);
      for (const table of [
        'ai_usage_ledger',
        'ai_user_daily_spend',
        'ai_reservations',
      ]) {
        const rows = await admin.query(
          `select 1 from private.${table} where user_id = any($1::uuid[])`,
          [users],
        );
        assert.equal(rows.rowCount, 0, table);
      }
      assert.equal(
        (
          await store.settle(
            inFlight.reservationId ?? '',
            a,
            'claude-haiku-5-5',
            usage(7),
          )
        ).tier,
        'exhausted',
      );
      const leftover = await admin.query(
        'select 1 from private.ai_reservations where id = $1::uuid',
        [inFlight.reservationId],
      );
      assert.equal(leftover.rowCount, 0);
    } finally {
      await admin
        .query(
          'delete from private.ai_reservations where user_id = any($1::uuid[])',
          [users],
        )
        .catch(() => undefined);
      await admin
        .query('delete from auth.users where id = any($1::uuid[])', [users])
        .catch(() => undefined);
      const row = before.rows[0];
      await admin
        .query(
          row === undefined
            ? 'delete from private.ai_global_daily_spend where day = $1::date'
            : `update private.ai_global_daily_spend
                  set cost_micro_usd = $2::bigint, request_count = $3
                where day = $1::date`,
          row === undefined ? [day] : [day, row.cost, row.requests],
        )
        .catch(() => undefined);
      await pool.end();
      await admin.end();
    }
  },
);
