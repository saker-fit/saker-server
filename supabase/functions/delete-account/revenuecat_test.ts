import {
  BillingCustomerError,
  createRevenueCatCustomerDeleter,
  type FetchLike,
} from './revenuecat.ts';
import { assert, assertEquals } from './test_support.ts';

const USER = '11111111-1111-4111-8111-111111111111';
const KEY = 'sk_testOnlyNotARealKey';

function fakeFetch(status: number, seen: { url?: string; init?: RequestInit }[]): FetchLike {
  return (input, init) => {
    seen.push({ url: input, init });
    return Promise.resolve(new Response('{"value":"secret body"}', { status }));
  };
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a rejection');
}

Deno.test('DELETE goes to the subscriber with the secret key', async () => {
  const seen: { url?: string; init?: RequestInit }[] = [];
  const deleter = createRevenueCatCustomerDeleter(KEY, fakeFetch(200, seen));
  assertEquals(await deleter.deleteCustomer(USER), 'deleted');
  assertEquals(seen.length, 1);
  assertEquals(seen[0].url, `https://api.revenuecat.com/v1/subscribers/${USER}`);
  assertEquals(seen[0].init?.method, 'DELETE');
  const headers = seen[0].init?.headers as Record<string, string>;
  assertEquals(headers.Authorization, `Bearer ${KEY}`);
});

Deno.test('the user id is path-encoded', async () => {
  const seen: { url?: string; init?: RequestInit }[] = [];
  const deleter = createRevenueCatCustomerDeleter(KEY, fakeFetch(200, seen));
  await deleter.deleteCustomer('a/b?c');
  assertEquals(seen[0].url, 'https://api.revenuecat.com/v1/subscribers/a%2Fb%3Fc');
});

Deno.test('404 means there was no customer', async () => {
  const deleter = createRevenueCatCustomerDeleter(KEY, fakeFetch(404, []));
  assertEquals(await deleter.deleteCustomer(USER), 'not_found');
});

Deno.test('other statuses fail with a code only', async () => {
  for (const status of [401, 429, 500]) {
    const deleter = createRevenueCatCustomerDeleter(KEY, fakeFetch(status, []));
    const error = await rejection(deleter.deleteCustomer(USER));
    assert(error instanceof BillingCustomerError);
    assertEquals(error.message, `revenuecat_delete_failed:http_${status}`);
    assert(!error.message.includes(KEY));
    assert(!error.message.includes(USER));
    assert(!error.message.includes('secret body'));
  }
});

Deno.test('a network error fails with a code only', async () => {
  const deleter = createRevenueCatCustomerDeleter(KEY, () =>
    Promise.reject(new TypeError(`connect failed for ${KEY}`)));
  const error = await rejection(deleter.deleteCustomer(USER));
  assertEquals(error.message, 'revenuecat_delete_failed:network');
});

Deno.test('only a secret sk_ key is accepted', () => {
  for (const bad of ['', 'goog_public', 'appl_public']) {
    let thrown: unknown;
    try {
      createRevenueCatCustomerDeleter(bad, fakeFetch(200, []));
    } catch (error) {
      thrown = error;
    }
    assert(thrown instanceof BillingCustomerError, bad);
  }
});
