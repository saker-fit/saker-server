// Opt-in: runs PgBillingStore against a disposable local Supabase database with migration
// 20261121100000 applied, as the restricted saker_semantic role. Skipped unless
// SAKER_BILLING_TEST_DATABASE_URL names a local postgres URL (for example
// postgresql://postgres:postgres@127.0.0.1:54322/postgres). Everything rolls back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { PgBillingStore, createIsPro } from '../src/billing.js';

const url = process.env.SAKER_BILLING_TEST_DATABASE_URL;
const local =
  url !== undefined &&
  ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

void test(
  'PgBillingStore against the real billing functions',
  {
    skip: local ? false : 'SAKER_BILLING_TEST_DATABASE_URL is not a local URL',
  },
  async () => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const user = '9e0b0000-0000-4000-8000-0000000002aa';
    try {
      await client.query('begin');
      await client.query(
        `insert into auth.users(id, instance_id, aud, role, email, raw_app_meta_data,
           raw_user_meta_data, is_anonymous, created_at, updated_at)
         values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           'billing-api@pro.invalid', '{}', '{}', false, now(), now())`,
        [user],
      );
      await client.query('set local role saker_semantic');
      const store = new PgBillingStore(client);
      const isPro = createIsPro(store);
      const base = Date.now();
      const write = (
        eventId: string,
        at: number,
        expires: number | null,
        grace: number | null = null,
      ) =>
        store.apply({
          userId: user,
          eventId,
          eventType: 'RENEWAL',
          sourceEventAt: new Date(at),
          active: expires !== null && (grace ?? expires) > at,
          expiresAt: expires === null ? null : new Date(expires),
          graceUntil: grace === null ? null : new Date(grace),
          periodType: 'normal',
          store: 'app_store',
          productId: 'saker_pro_yearly',
          originalTransactionRef: null,
        });

      assert.equal(await isPro(user), false);
      assert.equal(
        await write('E1', base - 60_000, base + 86_400_000),
        'applied',
      );
      assert.equal(await isPro(user), true);
      assert.equal(await store.eventProcessed('E1', user), true);
      assert.equal(await write('E1', base, null), 'duplicate');
      assert.equal(await write('E3', base - 1000, base - 5000), 'applied');
      assert.equal(await isPro(user), false);
      assert.equal(
        await write('E2', base - 30_000, base + 86_400_000),
        'stale',
      );
      assert.equal(await isPro(user), false);
      assert.equal(
        await write('E4', base, base - 5000, base + 86_400_000),
        'applied',
      );
      assert.equal(await isPro(user), true, 'grace period not honoured');
      // Malformed values surface as the sanitized store error, and roll back.
      await client.query('savepoint bad');
      await assert.rejects(
        store.apply({
          userId: user,
          eventId: 'E5',
          eventType: 'RENEWAL',
          sourceEventAt: new Date(base + 1000),
          active: true,
          expiresAt: null,
          graceUntil: null,
          periodType: null,
          store: null,
          productId: null,
          originalTransactionRef: 'GPA.raw',
        }),
        { code: 'billing_store_unavailable' },
      );
      await client.query('rollback to savepoint bad');
      assert.equal(await store.eventProcessed('E5', user), false);
      assert.equal(
        await store.apply({
          userId: '9e0b0000-0000-4000-8000-0000000002ff',
          eventId: 'E6',
          eventType: 'RENEWAL',
          sourceEventAt: new Date(base),
          active: false,
          expiresAt: null,
          graceUntil: null,
          periodType: null,
          store: null,
          productId: null,
          originalTransactionRef: null,
        }),
        'unknown_user',
      );
    } finally {
      await client.query('rollback').catch(() => undefined);
      await client.end();
    }
  },
);
