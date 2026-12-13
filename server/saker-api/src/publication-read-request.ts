import type { FastifyRequest } from 'fastify';
/** GET handlers do not pass through Fastify body parsing. Reject body framing
 * explicitly before private metadata or media work is admitted. */
export function publicationReadIsEmpty(
  request: Pick<FastifyRequest, 'headers' | 'body'>,
): boolean {
  return (
    request.body === undefined &&
    request.headers['transfer-encoding'] === undefined &&
    (request.headers['content-length'] === undefined ||
      request.headers['content-length'] === '0')
  );
}
