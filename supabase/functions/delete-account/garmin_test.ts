import { createGarminLinkForgetter } from './garmin.ts';
import { assertEquals } from './test_support.ts';

Deno.test('Garmin is asked to forget the caller, over https only', async () => {
  for (const origin of ['', 'http://api.test', 'not a url', 'https://u:p@api.test']) {
    assertEquals(createGarminLinkForgetter(origin), null, origin);
  }
  const calls: { url: string; init: RequestInit }[] = [];
  let answer: () => Promise<Response> = () => Promise.resolve(new Response('{"linked":false}'));
  const garmin = createGarminLinkForgetter('https://api.test', (url, init) => {
    calls.push({ url, init });
    return answer();
  })!;
  assertEquals(await garmin.forget('token-1'), 'done');
  assertEquals(calls[0].url, 'https://api.test/api/v1/garmin/link');
  assertEquals(calls[0].init.method, 'DELETE');
  assertEquals(calls[0].init.headers, { authorization: 'Bearer token-1' });
  assertEquals(calls[0].init.redirect, 'error');
  answer = () => Promise.resolve(new Response('', { status: 503 }));
  assertEquals(await garmin.forget('token-1'), 'failed');
  answer = () => Promise.reject(new Error('down'));
  assertEquals(await garmin.forget('token-1'), 'failed');
});
