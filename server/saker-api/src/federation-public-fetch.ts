import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { FederationSyntheticOrigins } from './federation-http-signatures.js';

/** SSRF-safe public fetch for remote actor documents, WebFinger resources and
 * remote objects.
 *
 * Every target is resolved before a socket is opened and the connection is
 * made to the resolved address while TLS verifies the original hostname, so a
 * name cannot change between the check and the connect. Any address inside a
 * private, loopback, link-local, carrier-grade NAT, multicast, reserved,
 * documentation or cloud-metadata range refuses the whole fetch (one bad
 * address among several refuses it too). Redirects are re-checked with the
 * same rules and capped. Bodies are capped in bytes and time, must arrive
 * unencoded and with the negotiated media type.
 *
 * The only non-HTTPS allowance is the owned disposable two-server fixture:
 * exactly the two `http://127.0.0.1:57000..59999` origins the harness injects
 * through [FederationSyntheticOrigins]. Nothing here reads environment
 * variables, follows a proxy or activates public federation. */
export const maximumFederationFetchBytes = 262_144;
export const federationFetchTimeoutMilliseconds = 10_000;
export const maximumFederationRedirects = 2;
export const federationActivityMediaTypes = Object.freeze([
  'application/activity+json',
  'application/ld+json',
] as const);
export const federationWebFingerMediaTypes = Object.freeze([
  'application/jrd+json',
  'application/json',
] as const);

export type FederationPublicFetchRefusal =
  | 'url_invalid'
  | 'scheme_refused'
  | 'port_refused'
  | 'credentials_refused'
  | 'hostname_refused'
  | 'address_refused'
  | 'resolution_failed'
  | 'redirect_refused'
  | 'status_refused'
  | 'gone'
  | 'media_type_refused'
  | 'encoding_refused'
  | 'size_exceeded'
  | 'timeout'
  | 'transport_failed';

export class FederationPublicFetchError extends Error {
  constructor(readonly code: FederationPublicFetchRefusal) {
    super(`Federation public fetch refused (${code})`);
    this.name = 'FederationPublicFetchError';
  }
}
function refuse(code: FederationPublicFetchRefusal): never {
  throw new FederationPublicFetchError(code);
}

export interface FederationFetchConnection {
  readonly method?: 'GET' | 'POST';
  readonly body?: Buffer;
  readonly url: URL;
  /** Resolved address the socket connects to; TLS still verifies `url.hostname`. */
  readonly address: string;
  readonly family: 4 | 6;
  readonly headers: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly maximumBytes: number;
}
export interface FederationFetchResponse {
  readonly status: number;
  /** Lower-cased names; repeated headers joined with `, `. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}
export interface FederationPublicFetchResult {
  /** Final URL after permitted redirects. */
  readonly url: string;
  readonly requestedUrl: string;
  readonly redirects: readonly string[];
  readonly addresses: readonly string[];
  readonly status: number;
  readonly mediaType: string;
  readonly body: Buffer;
  readonly sha256: string;
}
export interface FederationPublicFetchOptions {
  /** Address resolution; defaults to the system resolver (all records). */
  readonly lookup?: (hostname: string) => Promise<readonly string[]>;
  /** Single HTTP exchange to one resolved address; defaults to node http(s). */
  readonly connect?: (
    connection: FederationFetchConnection,
  ) => Promise<FederationFetchResponse>;
  readonly syntheticOrigins?: FederationSyntheticOrigins;
  readonly maximumBytes?: number;
  readonly timeoutMilliseconds?: number;
  readonly maximumRedirects?: number;
}
export interface FederationPublicFetch {
  get(
    url: string,
    accept: readonly string[],
    /** Added to the request; the fetch's own fields always win. */
    extraHeaders?: Readonly<Record<string, string>>,
  ): Promise<FederationPublicFetchResult>;
}
export interface FederationPublicPostResponse {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Buffer;
}
/** Adds delivery: the same address and name checks, and no redirect is followed,
 * because a signature binds the exact target. */
export interface FederationPublicDeliveryFetch extends FederationPublicFetch {
  post(
    url: string,
    headers: Readonly<Record<string, string>>,
    body: Buffer,
    signal: AbortSignal,
  ): Promise<FederationPublicPostResponse>;
}

const hostnameLabel = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const refusedSuffixes = [
  'localhost',
  'local',
  'internal',
  'arpa',
  'onion',
  'test',
  'invalid',
  'example',
];

/** Loopback-only fixture origins, validated exactly like the signature layer. */
export function permittedSyntheticOrigins(
  policy?: FederationSyntheticOrigins,
): readonly string[] {
  if (policy === undefined) return [];
  if (policy.origins.length !== 2 || new Set(policy.origins).size !== 2)
    refuse('url_invalid');
  for (const value of policy.origins) {
    let uri: URL;
    try {
      uri = new URL(value);
    } catch {
      return refuse('url_invalid');
    }
    if (
      uri.origin !== value ||
      uri.protocol !== 'http:' ||
      uri.hostname !== '127.0.0.1' ||
      Number(uri.port) < 57000 ||
      Number(uri.port) > 59999
    )
      refuse('url_invalid');
  }
  return policy.origins;
}

function parseIpv4(value: string): number[] | undefined {
  const parts = value.split('.');
  if (parts.length !== 4) return undefined;
  const octets = parts.map((part) =>
    /^(0|[1-9][0-9]{0,2})$/.test(part) ? Number(part) : -1,
  );
  return octets.every((octet) => octet >= 0 && octet <= 255)
    ? octets
    : undefined;
}
function ipv4IsPublic(octets: readonly number[]): boolean {
  const [a = 0, b = 0, c = 0] = octets;
  if (a === 0) return false; // "this" network, incl. 0.0.0.0
  if (a === 10) return false; // RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT 100.64/10
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local incl. 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return false; // RFC 1918
  if (a === 192 && b === 0 && c === 0) return false; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return false; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay anycast
  if (a === 192 && b === 168) return false; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}
function parseIpv6(value: string): number[] | undefined {
  // Returns eight 16-bit groups. Handles `::` and an embedded IPv4 tail.
  let text = value.toLowerCase();
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  const zone = text.indexOf('%');
  if (zone >= 0) text = text.slice(0, zone);
  if (isIP(text) !== 6) return undefined;
  let tail: number[] = [];
  const lastColon = text.lastIndexOf(':');
  const last = text.slice(lastColon + 1);
  if (last.includes('.')) {
    const v4 = parseIpv4(last);
    if (v4 === undefined) return undefined;
    const [a = 0, b = 0, c = 0, d = 0] = v4;
    tail = [(a << 8) | b, (c << 8) | d];
    text = text.slice(0, lastColon + 1);
    if (text.endsWith('::')) text = text.slice(0, -1);
    else text = text.slice(0, -1);
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const groups = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((group) => parseInt(group, 16));
  const head = groups(halves[0] ?? '');
  const rest = halves.length === 2 ? groups(halves[1] ?? '') : [];
  const fill = 8 - head.length - rest.length - tail.length;
  if (fill < 0 || (halves.length === 1 && fill !== 0)) return undefined;
  const result = [...head, ...Array<number>(fill).fill(0), ...rest, ...tail];
  return result.length === 8 && result.every((g) => g >= 0 && g <= 0xffff)
    ? result
    : undefined;
}
function ipv6IsPublic(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] =
    groups;
  const embedded = (hi: number, lo: number): boolean =>
    ipv4IsPublic([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
  if (groups.every((g) => g === 0)) return false; // ::
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
    if (g5 === 0 && g6 === 0 && g7 === 1) return false; // ::1
    if (g5 === 0xffff) return embedded(g6, g7); // ::ffff:a.b.c.d
    if (g5 === 0 && (g6 !== 0 || g7 !== 0)) return false; // deprecated compat
  }
  if (
    g0 === 0x64 &&
    g1 === 0xff9b &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0
  )
    return embedded(g6, g7); // NAT64 64:ff9b::/96
  if (g0 === 0x64 && g1 === 0xff9b && (g2 & 0xfffe) === 0x0001) return false; // local-use NAT64 64:ff9b:1::/48
  if (g0 === 0x2002) return embedded(g1, g2); // 6to4
  if (g0 === 0x2001 && g1 === 0) return false; // Teredo
  if (g0 === 0x2001 && g1 === 0xdb8) return false; // documentation
  if ((g0 & 0xfe00) === 0xfc00) return false; // unique local fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return false; // link-local
  if ((g0 & 0xffc0) === 0xfec0) return false; // site-local (deprecated)
  if ((g0 & 0xff00) === 0xff00) return false; // multicast
  if ((g0 & 0xe000) !== 0x2000) return false; // outside global unicast 2000::/3
  return true;
}

/** True only for globally routable unicast addresses. */
export function isPublicFederationAddress(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4 !== undefined) return ipv4IsPublic(v4);
  const v6 = parseIpv6(address);
  return v6 !== undefined && ipv6IsPublic(v6);
}

function parseTarget(
  value: string,
  synthetic: readonly string[],
): { url: URL; fixture: boolean } {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^[\x21-\x7e]+$/.test(value)
  )
    refuse('url_invalid');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return refuse('url_invalid');
  }
  if (url.href !== value || url.hash) refuse('url_invalid');
  if (url.username || url.password) refuse('credentials_refused');
  if (synthetic.includes(url.origin)) return { url, fixture: true };
  if (url.protocol !== 'https:') refuse('scheme_refused');
  if (url.port !== '') refuse('port_refused');
  const hostname = url.hostname.toLowerCase();
  if (hostname.startsWith('[') || isIP(hostname) !== 0)
    refuse('hostname_refused');
  const labels = hostname.split('.');
  if (
    hostname.length > 253 ||
    labels.length < 2 ||
    labels.some((label) => !hostnameLabel.test(label)) ||
    refusedSuffixes.includes(labels[labels.length - 1] ?? '')
  )
    refuse('hostname_refused');
  return { url, fixture: false };
}

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  const records = await dnsLookup(hostname, { all: true, order: 'verbatim' });
  return records.map((record) => record.address);
}

function defaultConnect(
  connection: FederationFetchConnection,
): Promise<FederationFetchResponse> {
  const { url, address, family, headers, signal, maximumBytes } = connection;
  const method = connection.method ?? 'GET';
  const secure = url.protocol === 'https:';
  const issue = secure ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (
      error: Error | undefined,
      value?: FederationFetchResponse,
    ) => {
      if (settled) return;
      settled = true;
      if (error !== undefined || value === undefined)
        reject(error ?? new Error('fetch'));
      else resolve(value);
    };
    const req = issue(
      {
        protocol: url.protocol,
        host: address,
        family,
        port: url.port === '' ? (secure ? 443 : 80) : Number(url.port),
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        signal,
        agent: false,
        maxHeaderSize: 16_384,
        ...(secure ? { servername: url.hostname } : {}),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let length = 0;
        response.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length > maximumBytes) {
            // Settle before destroying: teardown may emit 'aborted' or
            // 'error' synchronously, and the cause must stay the size cap.
            finish(new FederationPublicFetchError('size_exceeded'));
            response.destroy();
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', (error) => finish(error));
        response.on('aborted', () => finish(new Error('aborted')));
        response.on('end', () => {
          const lowered: Record<string, string> = {};
          for (const [name, value] of Object.entries(response.headers)) {
            if (typeof value === 'string') lowered[name.toLowerCase()] = value;
            else if (Array.isArray(value))
              lowered[name.toLowerCase()] = value.join(', ');
          }
          finish(undefined, {
            status: response.statusCode ?? 0,
            headers: lowered,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('error', (error) => finish(error));
    req.end(connection.body);
  });
}

function mediaTypeOf(contentType: string | undefined): string {
  if (contentType === undefined) return '';
  const type = contentType.split(';')[0] ?? '';
  return type.trim().toLowerCase();
}

export function createFederationPublicFetch(
  options: FederationPublicFetchOptions = {},
): FederationPublicDeliveryFetch {
  const synthetic = permittedSyntheticOrigins(options.syntheticOrigins);
  const lookup = options.lookup ?? defaultLookup;
  const connect = options.connect ?? defaultConnect;
  const maximumBytes = options.maximumBytes ?? maximumFederationFetchBytes;
  const timeout =
    options.timeoutMilliseconds ?? federationFetchTimeoutMilliseconds;
  const maximumRedirects =
    options.maximumRedirects ?? maximumFederationRedirects;
  if (
    !Number.isSafeInteger(maximumBytes) ||
    maximumBytes < 1 ||
    !Number.isSafeInteger(timeout) ||
    timeout < 1 ||
    !Number.isSafeInteger(maximumRedirects) ||
    maximumRedirects < 0
  )
    throw new RangeError('Invalid federation fetch limits');

  async function resolveAddress(target: {
    url: URL;
    fixture: boolean;
  }): Promise<{ address: string; family: 4 | 6 }> {
    if (target.fixture) return { address: '127.0.0.1', family: 4 };
    let addresses: readonly string[];
    try {
      addresses = await lookup(target.url.hostname.toLowerCase());
    } catch {
      return refuse('resolution_failed');
    }
    if (addresses.length === 0 || addresses.length > 32)
      refuse('resolution_failed');
    for (const address of addresses) {
      if (isIP(address) === 0 || !isPublicFederationAddress(address))
        refuse('address_refused');
    }
    const first = addresses[0] ?? refuse('resolution_failed');
    return { address: first, family: isIP(first) === 6 ? 6 : 4 };
  }

  return Object.freeze({
    async post(
      url: string,
      headers: Readonly<Record<string, string>>,
      body: Buffer,
      external: AbortSignal,
    ): Promise<FederationPublicPostResponse> {
      const target = parseTarget(url, synthetic);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      const signal = AbortSignal.any([controller.signal, external]);
      const aborted = new Promise<never>((_, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(new FederationPublicFetchError('timeout')),
          { once: true },
        );
      });
      aborted.catch(() => undefined);
      try {
        signal.throwIfAborted();
        const resolved = await Promise.race([resolveAddress(target), aborted]);
        const response = await Promise.race([
          connect({
            url: target.url,
            address: resolved.address,
            family: resolved.family,
            headers: {
              ...headers,
              host: target.url.host,
              'accept-encoding': 'identity',
              'content-length': String(body.byteLength),
              'user-agent': 'Saker-Federation/1 (+https://saker.fit)',
            },
            signal,
            maximumBytes,
            method: 'POST',
            body,
          }),
          aborted,
        ]);
        if ([301, 302, 303, 307, 308].includes(response.status))
          refuse('redirect_refused');
        return Object.freeze({
          status: response.status,
          headers: Object.freeze(
            Object.entries(response.headers).map(([name, value]) =>
              Object.freeze([name, value] as const),
            ),
          ),
          body: Buffer.from(response.body),
        });
      } catch (error) {
        if (error instanceof FederationPublicFetchError) throw error;
        if (signal.aborted) refuse('timeout');
        return refuse('transport_failed');
      } finally {
        clearTimeout(timer);
      }
    },
    async get(
      url: string,
      accept: readonly string[],
      extraHeaders: Readonly<Record<string, string>> = {},
    ): Promise<FederationPublicFetchResult> {
      if (
        accept.length === 0 ||
        accept.some((type) => !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type))
      )
        throw new RangeError('Invalid accepted media types');
      const requested = url;
      const redirects: string[] = [];
      const addresses: string[] = [];
      let target = parseTarget(url, synthetic);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      // A transport that ignores its signal must still not hold the caller
      // past the deadline.
      const aborted = new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(new FederationPublicFetchError('timeout')),
          { once: true },
        );
      });
      aborted.catch(() => undefined);
      const expired = (): boolean => controller.signal.aborted;
      try {
        for (;;) {
          // A stalled resolver must not outlive the deadline either, and nothing
          // connects once it has passed.
          let resolved: { address: string; family: 4 | 6 };
          try {
            resolved = await Promise.race([resolveAddress(target), aborted]);
          } catch (error) {
            if (expired()) refuse('timeout');
            throw error;
          }
          if (expired()) refuse('timeout');
          addresses.push(resolved.address);
          let response: FederationFetchResponse;
          try {
            response = await Promise.race([
              connect({
                url: target.url,
                address: resolved.address,
                family: resolved.family,
                headers: {
                  ...extraHeaders,
                  host: target.url.host,
                  accept: accept.join(', '),
                  'accept-encoding': 'identity',
                  'user-agent': 'Saker-Federation/1 (+https://saker.fit)',
                },
                signal: controller.signal,
                maximumBytes,
              }),
              aborted,
            ]);
          } catch (error) {
            if (expired()) refuse('timeout');
            if (error instanceof FederationPublicFetchError) throw error;
            return refuse('transport_failed');
          }
          if (expired()) refuse('timeout');
          if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.location;
            if (location === undefined || redirects.length >= maximumRedirects)
              refuse('redirect_refused');
            let next: URL;
            try {
              next = new URL(location, target.url);
            } catch {
              return refuse('redirect_refused');
            }
            let parsed: { url: URL; fixture: boolean };
            try {
              parsed = parseTarget(next.href, synthetic);
            } catch {
              return refuse('redirect_refused');
            }
            // A fixture origin may only redirect inside the owned pair, and a
            // public origin may never redirect into the fixture allowance.
            if (parsed.fixture !== target.fixture) refuse('redirect_refused');
            redirects.push(parsed.url.href);
            target = parsed;
            continue;
          }
          if (response.status === 410) refuse('gone');
          if (response.status !== 200) refuse('status_refused');
          const encoding = response.headers['content-encoding'];
          if (
            encoding !== undefined &&
            encoding.trim().toLowerCase() !== 'identity'
          )
            refuse('encoding_refused');
          const declared = response.headers['content-length'];
          if (
            declared !== undefined &&
            (!/^\d{1,9}$/.test(declared.trim()) ||
              Number(declared) > maximumBytes)
          )
            refuse('size_exceeded');
          if (response.body.byteLength > maximumBytes) refuse('size_exceeded');
          const mediaType = mediaTypeOf(response.headers['content-type']);
          if (!accept.includes(mediaType)) refuse('media_type_refused');
          const body = Buffer.from(response.body);
          return Object.freeze({
            url: target.url.href,
            requestedUrl: requested,
            redirects: Object.freeze(redirects),
            addresses: Object.freeze(addresses),
            status: response.status,
            mediaType,
            body,
            sha256: createHash('sha256').update(body).digest('hex'),
          });
        }
      } finally {
        clearTimeout(timer);
      }
    },
  });
}
