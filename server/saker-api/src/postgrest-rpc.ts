import {
  ApiError,
  authenticationRequired,
  dependencyUnavailable,
} from './errors.js';

export type PostgrestFetch = (
  input: string | URL,
  init: RequestInit,
) => Promise<Response>;

export interface PostgrestRpcClientOptions {
  readonly restUrl: string | URL;
  readonly publishableKey: string;
  readonly fetch: PostgrestFetch;
  readonly timeoutMilliseconds?: number;
  readonly maximumResponseBytes?: number;
  readonly mapDomainError?: (
    machineCode: string | undefined,
    status: number,
  ) => ApiError | undefined;
}

export interface PostgrestRpc {
  callAuthenticated<T>(
    rpcName: string,
    accessToken: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<T>;

  callAnonymous<T>(
    rpcName: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<T>;
}

const defaultTimeoutMilliseconds = 5_000;
const defaultMaximumResponseBytes = 1024 * 1024;
const rpcNamePattern = /^[a-z][a-z0-9_]*$/;
const jsonContentTypePattern =
  /^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json(?:\s*;|$)/i;

export class PostgrestRpcClient implements PostgrestRpc {
  private readonly restUrl: URL;
  private readonly publishableKey: string;
  private readonly fetchImplementation: PostgrestFetch;
  private readonly timeoutMilliseconds: number;
  private readonly maximumResponseBytes: number;
  private readonly mapDomainError: PostgrestRpcClientOptions['mapDomainError'];

  public constructor(options: PostgrestRpcClientOptions) {
    this.restUrl = normalizeRestUrl(options.restUrl);
    this.publishableKey = requireHeaderCredential(
      options.publishableKey,
      'publishable key',
    );
    this.fetchImplementation = options.fetch;
    this.mapDomainError = options.mapDomainError;
    this.timeoutMilliseconds = requirePositiveInteger(
      options.timeoutMilliseconds ?? defaultTimeoutMilliseconds,
      'timeoutMilliseconds',
    );
    this.maximumResponseBytes = requirePositiveInteger(
      options.maximumResponseBytes ?? defaultMaximumResponseBytes,
      'maximumResponseBytes',
    );
  }

  public callAuthenticated<T>(
    rpcName: string,
    accessToken: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<T> {
    return this.call<T>(rpcName, body, requireAccessToken(accessToken));
  }

  public callAnonymous<T>(
    rpcName: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<T> {
    return this.call<T>(rpcName, body);
  }

  private async call<T>(
    rpcName: string,
    body: Readonly<Record<string, unknown>>,
    accessToken?: string,
  ): Promise<T> {
    if (!rpcNamePattern.test(rpcName)) {
      throw invalidStoreRequest();
    }

    let serializedBody: string;
    try {
      serializedBody = JSON.stringify(body);
    } catch {
      throw invalidStoreRequest();
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, this.timeoutMilliseconds);

    try {
      let response: Response;
      try {
        const headers: Record<string, string> = {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          apikey: this.publishableKey,
        };
        if (accessToken !== undefined) {
          headers.Authorization = `Bearer ${accessToken}`;
        }
        response = await this.fetchImplementation(
          new URL(`rpc/${rpcName}`, this.restUrl),
          {
            body: serializedBody,
            headers,
            method: 'POST',
            redirect: 'error',
            signal: controller.signal,
          },
        );
      } catch {
        throw dependencyUnavailable();
      }

      let responseBody: Uint8Array;
      try {
        responseBody = await readBoundedResponse(
          response,
          this.maximumResponseBytes,
        );
      } catch (error) {
        if (error instanceof ResponseTooLargeError) {
          throw invalidStoreResponse();
        }
        throw dependencyUnavailable();
      }

      const contentType = response.headers.get('content-type');
      const isJson =
        contentType !== null && jsonContentTypePattern.test(contentType);
      const parsed = isJson ? parseJson(responseBody) : invalidJsonResult;

      if (!response.ok) {
        const machineCode = machineErrorCode(
          parsed.valid ? parsed.value : undefined,
        );
        const domainError = this.mapDomainError?.(machineCode, response.status);
        if (domainError !== undefined) throw domainError;
        throw mapPostgrestError(
          response.status,
          response.headers.get('retry-after'),
          machineCode,
        );
      }
      if (!isJson || !parsed.valid) {
        throw invalidStoreResponse();
      }
      return parsed.value as T;
    } finally {
      clearTimeout(timeout);
    }
  }
}

class ResponseTooLargeError extends Error {}

type JsonParseResult =
  { readonly valid: true; readonly value: unknown } | { readonly valid: false };

const invalidJsonResult: JsonParseResult = Object.freeze({ valid: false });

async function readBoundedResponse(
  response: Response,
  maximumBytes: number,
): Promise<Uint8Array> {
  const declaredLength = response.headers.get('content-length');
  if (
    declaredLength !== null &&
    /^\d+$/.test(declaredLength) &&
    Number(declaredLength) > maximumBytes
  ) {
    throw new ResponseTooLargeError();
  }
  if (response.body === null) return new Uint8Array();

  const reader =
    response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let byteCount = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    byteCount += result.value.byteLength;
    if (byteCount > maximumBytes) {
      void reader.cancel().catch(() => {
        // The response is already rejected; cancellation failure is immaterial.
      });
      throw new ResponseTooLargeError();
    }
    chunks.push(result.value);
  }

  const combined = new Uint8Array(byteCount);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function parseJson(value: Uint8Array): JsonParseResult {
  try {
    return {
      valid: true,
      value: JSON.parse(new TextDecoder().decode(value)) as unknown,
    };
  } catch {
    return invalidJsonResult;
  }
}

function machineErrorCode(value: unknown): string | undefined {
  if (value === null || Array.isArray(value) || typeof value !== 'object') {
    return undefined;
  }
  const code = (value as Readonly<Record<string, unknown>>).code;
  return typeof code === 'string' && code.length <= 64 ? code : undefined;
}

function mapPostgrestError(
  status: number,
  retryAfter: string | null,
  machineCode: string | undefined,
): ApiError {
  if (machineCode === 'PA429')
    return new ApiError(
      429,
      'preview_limit',
      'rate_limited',
      'Too many pending previews. Retry after they expire.',
      { retryAfterSeconds: 900 },
    );
  const planErrors: Record<string, [number, string]> = {
    PA409: [409, 'plan_conflict'],
    PA404: [404, 'not_found'],
    PA410: [410, 'preview_expired'],
    PA422: [422, 'domain_unavailable'],
  };
  const planError =
    machineCode === undefined ? undefined : planErrors[machineCode];
  if (planError !== undefined)
    return new ApiError(
      planError[0],
      planError[1],
      'permanent_request',
      'The plan request could not be applied.',
    );
  if (
    status === 401 ||
    machineCode === 'PGRST301' ||
    machineCode === 'PGRST302' ||
    machineCode === 'PGRST303'
  ) {
    return authenticationRequired(
      'sync_store_authentication_failed',
      'Authentication is required.',
    );
  }
  if (machineCode === '42501' || status === 403) {
    return new ApiError(
      403,
      'sync_store_forbidden',
      'permanent_request',
      'The synchronization request is not authorized.',
    );
  }
  if (status === 429) {
    const retryAfterSeconds = boundedRetryAfter(retryAfter);
    if (retryAfterSeconds === undefined) return dependencyUnavailable();
    return new ApiError(
      429,
      'sync_store_rate_limited',
      'rate_limited',
      'Synchronization storage is temporarily rate limited.',
      { retryAfterSeconds },
    );
  }
  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    isRetryableDatabaseCode(machineCode)
  ) {
    return dependencyUnavailable();
  }
  if (machineCode === '22023') {
    return new ApiError(
      400,
      'sync_store_request_rejected',
      'permanent_request',
      'The synchronization request was rejected.',
    );
  }
  if (machineCode !== undefined && /^PGRST1\d\d$/.test(machineCode)) {
    return unexpectedStoreResponse();
  }
  if (status === 404 || status === 405) {
    return dependencyUnavailable();
  }
  return unexpectedStoreResponse();
}

function isRetryableDatabaseCode(code: string | undefined): boolean {
  return (
    // PostgreSQL rolls back these transactions completely. The immutable
    // operation receipt makes the existing client retry safe after either.
    code === '40001' ||
    code === '40P01' ||
    // lock_not_available (lock_timeout) and query_canceled (statement
    // timeout) also roll the whole PostgREST transaction back. They are
    // transient contention, so the client backs off and retries instead of
    // parking the sync channel as failed.
    code === '55P03' ||
    code === '57014' ||
    code === '42883' ||
    code === 'PGRST000' ||
    code === 'PGRST001' ||
    code === 'PGRST002' ||
    code === 'PGRST003' ||
    code === 'PGRST125' ||
    code === 'PGRST126' ||
    code === 'PGRST202' ||
    code?.startsWith('08') === true ||
    code?.startsWith('53') === true
  );
}

function boundedRetryAfter(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 3600
    ? parsed
    : undefined;
}

function normalizeRestUrl(value: string | URL): URL {
  const url = new URL(value.toString());
  if (
    (url.protocol !== 'https:' && url.protocol !== 'http:') ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new TypeError('restUrl must be an HTTP(S) URL without credentials.');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function requireAccessToken(value: string): string {
  try {
    return requireHeaderCredential(value, 'access token');
  } catch {
    throw authenticationRequired('invalid_access_token');
  }
}

function requireHeaderCredential(value: string, name: string): string {
  if (value.length === 0 || value.trim() !== value || /[\r\n]/.test(value)) {
    throw new TypeError(`${name} must be a non-empty header value.`);
  }
  return value;
}

function requirePositiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer.`);
  }
  return value;
}

function invalidStoreRequest(): ApiError {
  return new ApiError(
    500,
    'invalid_sync_store_request',
    'unexpected',
    'Synchronization storage request construction failed.',
  );
}

function invalidStoreResponse(): ApiError {
  return new ApiError(
    500,
    'invalid_sync_store_response',
    'unexpected',
    'Synchronization storage returned an invalid response.',
  );
}

function unexpectedStoreResponse(): ApiError {
  return new ApiError(
    500,
    'sync_store_unexpected_response',
    'unexpected',
    'Synchronization storage returned an unexpected response.',
  );
}
