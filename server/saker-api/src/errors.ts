export type FailureKind =
  | 'authentication_required'
  | 'client_upgrade_required'
  | 'permanent_request'
  | 'rate_limited'
  | 'retryable_transport'
  | 'unexpected';

export class ApiError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: string,
    public readonly failureKind: FailureKind,
    message: string,
    public readonly options: {
      readonly retryAfterSeconds?: number;
      readonly minimumClientVersion?: number;
      readonly index?: number;
    } = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function authenticationRequired(
  code = 'authentication_required',
  message = 'Authentication is required.',
): ApiError {
  return new ApiError(401, code, 'authentication_required', message);
}

export function dependencyUnavailable(): ApiError {
  return new ApiError(
    503,
    'sync_store_unavailable',
    'retryable_transport',
    'Synchronization storage is temporarily unavailable.',
  );
}

export function syncCanaryUnavailable(): ApiError {
  return new ApiError(
    503,
    'sync_canary_unavailable',
    'retryable_transport',
    'Synchronization is not enabled for this account.',
    { retryAfterSeconds: 300 },
  );
}

export function requestTooLarge(message: string): ApiError {
  return new ApiError(413, 'request_too_large', 'permanent_request', message);
}
