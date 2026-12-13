import { assertEquals } from 'jsr:@std/assert@1';
import { BodyTooLargeError, readBodyText } from './body.ts';

function chunked(chunks: number, size: number, pulled: { count: number }): Request {
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled.count >= chunks) return controller.close();
      pulled.count += 1;
      controller.enqueue(new Uint8Array(size).fill(0x61));
    },
  });
  return new Request('http://x', {
    method: 'POST',
    body: stream,
    // @ts-ignore: needed by some runtimes for a stream body
    duplex: 'half',
  });
}

Deno.test('a chunked body stops being read at the cap', async () => {
  const pulled = { count: 0 };
  let error: unknown = null;
  await readBodyText(chunked(1000, 1024, pulled), 4096).catch((e) => (error = e));
  assertEquals(error instanceof BodyTooLargeError, true);
  assertEquals(pulled.count < 10, true);
});

Deno.test('a declared oversize body is refused before reading', async () => {
  const req = new Request('http://x', {
    method: 'POST',
    body: 'x'.repeat(10),
    headers: { 'content-length': '999999' },
  });
  let error: unknown = null;
  await readBodyText(req, 100).catch((e) => (error = e));
  assertEquals(error instanceof BodyTooLargeError, true);
});

Deno.test('a body within the cap is returned as text', async () => {
  const req = new Request('http://x', { method: 'POST', body: '{"a":"é"}' });
  assertEquals(await readBodyText(req, 100), '{"a":"é"}');
  assertEquals(await readBodyText(new Request('http://x'), 100), '');
});
