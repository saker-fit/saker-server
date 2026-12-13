import type { FastifyInstance } from 'fastify';

// The API serves JSON to the app, never pages, so every response can deny
// framing, scripts and content sniffing. HSTS is sent only when the API is
// served over HTTPS; browsers ignore it over plain HTTP, and loopback
// development stays usable.
export const securityHeaders = Object.freeze({
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
});

export const strictTransportSecurity = 'max-age=31536000; includeSubDomains';

export function registerSecurityHeaders(
  app: FastifyInstance,
  apiBaseUri: URL,
): void {
  const https = apiBaseUri.protocol === 'https:';
  app.addHook('onSend', (_request, reply, payload, done) => {
    for (const [name, value] of Object.entries(securityHeaders)) {
      void reply.header(name, value);
    }
    if (https) {
      void reply.header('strict-transport-security', strictTransportSecurity);
    }
    // Responses can carry private data. Routes that may be cached set their
    // own policy, which is kept.
    if (!reply.hasHeader('cache-control')) {
      void reply.header('cache-control', 'no-store');
    }
    done(null, payload);
  });
}
