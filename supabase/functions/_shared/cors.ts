// CORS for Edge Functions a browser may call (delete-account, off-text-search).
//
// Both authenticate with a bearer token, never a cookie, so CORS is not what
// protects them. It is still limited to Saker's own web origins (and local
// development) instead of '*'. The mobile apps send no Origin and are not
// affected. A function only the database or a worker calls sets no CORS.

export const ALLOWED_ORIGINS: ReadonlySet<string> = new Set([
  'https://saker.fit',
  'https://www.saker.fit',
  'https://app.saker.fit',
]);

const LOCAL_DEV_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

const BASE_HEADERS = {
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, idempotency-key, x-idempotency-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '600',
  Vary: 'Origin',
};

export function isAllowedOrigin(origin: string | null): origin is string {
  return !!origin && (ALLOWED_ORIGINS.has(origin) || LOCAL_DEV_ORIGIN.test(origin));
}

/** CORS headers for this request: the origin is echoed only when allowed. */
export function corsHeadersFor(req: Request): Record<string, string> {
  const origin = req.headers.get('Origin');
  return isAllowedOrigin(origin)
    ? { ...BASE_HEADERS, 'Access-Control-Allow-Origin': origin }
    : { ...BASE_HEADERS };
}

/** Wraps a handler: answers preflights and adds CORS headers to every response. */
export function withCors(
  handler: (req: Request) => Promise<Response>,
): (req: Request) => Promise<Response> {
  return async (req: Request) => {
    const cors = corsHeadersFor(req);
    if (req.method === 'OPTIONS') {
      return new Response('ok', { headers: cors });
    }
    const response = await handler(req);
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(cors)) headers.set(name, value);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}
