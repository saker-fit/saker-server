import type { FastifyInstance } from 'fastify';
import type { AuthVerifier } from './auth.js';
import { authenticateRequest } from './request-auth.js';
import type { SakerApiConfig } from './config.js';
import type { ConnectStore } from './connect-store.js';
import { ApiError } from './errors.js';
import { requirePermission } from './permissions.js';
import {
  changeResultDecoder,
  maximumChangesetBytes,
  validateChangeRequest,
} from '../client/src/changes.js';

// Approval-gated changesets. Scopes are enforced per domain in the database:
// at preview from the request, at apply and status from the stored review.
export function registerChangeRoutes(
  app: FastifyInstance,
  options: {
    config: SakerApiConfig;
    authVerifier: AuthVerifier;
    connectStore?: ConnectStore;
  },
): void {
  const routes = [
    ['POST', '/api/v1/changes/preview', 'preview'],
    ['POST', '/api/v1/changes/apply', 'apply'],
    ['GET', '/api/v1/changes/:id', 'status'],
  ] as const;
  for (const [method, url, action] of routes)
    app.route<{ Params: { id?: string } }>({
      method,
      url,
      bodyLimit: maximumChangesetBytes,
      config: {
        sakerAuthenticated: true,
        rateLimit: { max: 30, timeWindow: '1 minute' },
      },
      handler: async (request, reply) => {
        void reply.header('cache-control', 'no-store');
        const p = await authenticateRequest(request, options.authVerifier);
        // Refuses third-party tokens; domain scopes are checked in the database.
        requirePermission(p, 'profile:read');
        const store = options.connectStore;
        if (
          options.config.changesEnabled !== true ||
          store?.change === undefined
        )
          throw new ApiError(
            503,
            'capability_unavailable',
            'retryable_transport',
            'Changes are unavailable.',
          );
        if (Object.keys(request.query as object).length > 0) throw invalid();
        const body: unknown =
          action === 'status'
            ? { preview_id: request.params.id }
            : request.body;
        try {
          validateChangeRequest(action, body);
        } catch {
          throw invalid();
        }
        let result: unknown;
        try {
          result = await store.change(p, action, body);
        } catch (error) {
          if (error instanceof ApiError && error.code === 'plan_conflict')
            throw new ApiError(
              409,
              'request_id_reused',
              'permanent_request',
              'The request ID was already used for a different changeset.',
            );
          throw error;
        }
        let decoded;
        try {
          decoded = changeResultDecoder(result);
        } catch {
          throw new ApiError(
            500,
            'invalid_semantic_store_response',
            'unexpected',
            'Application storage returned an invalid response.',
          );
        }
        const index =
          'index' in decoded && decoded.index !== null
            ? { index: decoded.index }
            : {};
        if (decoded.status === 'conflict')
          throw new ApiError(
            409,
            'change_conflict',
            'permanent_request',
            'A record changed. Refresh and review a new preview.',
            index,
          );
        if (decoded.status === 'rejected')
          throw new ApiError(
            422,
            decoded.code,
            'permanent_request',
            'The requested change is not supported for these records.',
            index,
          );
        return decoded;
      },
    });
}
function invalid(): ApiError {
  return new ApiError(
    400,
    'invalid_request',
    'permanent_request',
    'Invalid change request.',
  );
}
