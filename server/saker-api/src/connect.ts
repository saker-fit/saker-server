import type { FastifyInstance } from 'fastify';
import type { AuthVerifier } from './auth.js';
import { authenticateRequest } from './request-auth.js';
import type { SakerApiConfig } from './config.js';
import type { ConnectStore } from './connect-store.js';
import { ApiError } from './errors.js';
import { requireFirstParty, requirePermission } from './permissions.js';
import {
  planDetailDecoder,
  planResultDecoder,
  validatePlanRequest,
  planExerciseSearchDecoder,
} from '../client/src/planner.js';
import {
  array,
  boolean,
  id,
  nullable,
  object,
  text,
  timestamp,
} from '../client/src/contracts.js';

export function registerConnectRoutes(
  app: FastifyInstance,
  options: {
    config: SakerApiConfig;
    authVerifier: AuthVerifier;
    connectStore?: ConnectStore;
  },
): void {
  const routes = [
    ['GET', '/api/v1/planner/exercises', 'exercises'],
    ['GET', '/api/v1/planner/workouts/:id', 'detail'],
    ['POST', '/api/v1/planner/changes/preview', 'preview'],
    ['POST', '/api/v1/planner/changes/apply', 'apply'],
    ['POST', '/api/v1/ai/connections', 'create'],
    ['GET', '/api/v1/ai/connections', 'list'],
    ['DELETE', '/api/v1/ai/connections/:id', 'revoke'],
  ] as const;
  for (const [method, url, action] of routes)
    app.route<{ Params: { id?: string } }>({
      method,
      url,
      bodyLimit: 70000,
      config: {
        sakerAuthenticated: true,
        rateLimit: { max: 30, timeWindow: '1 minute' },
      },
      handler: async (request, reply) => {
        void reply.header('cache-control', 'no-store');
        const p = await authenticateRequest(request, options.authVerifier);
        const management = ['create', 'list', 'revoke'].includes(action);
        if (management) requireFirstParty(p);
        else
          requirePermission(
            p,
            action === 'detail' || action === 'exercises'
              ? 'planner:read'
              : 'planner:write',
          );
        if (
          (!management && options.config.plannerWritesEnabled !== true) ||
          options.connectStore === undefined
        )
          throw new ApiError(
            503,
            'capability_unavailable',
            'retryable_transport',
            'Plan editing is unavailable.',
          );
        if (
          action !== 'exercises' &&
          Object.keys(request.query as object).length > 0
        )
          throw invalid();
        let body: unknown =
          action === 'detail' || action === 'revoke'
            ? { id: request.params.id }
            : action === 'list'
              ? {}
              : action === 'exercises'
                ? request.query
                : request.body;
        if (management) {
          if (action === 'revoke') {
            try {
              id(request.params.id);
            } catch {
              throw invalid();
            }
          }
          if (action === 'create') {
            const d = options.config.delegation;
            if (d === undefined)
              throw new ApiError(
                503,
                'capability_unavailable',
                'retryable_transport',
                'Connect AI is unavailable.',
              );
            if (
              body === null ||
              typeof body !== 'object' ||
              Array.isArray(body) ||
              Object.keys(body).join(',') !== 'permissions'
            )
              throw invalid();
            body = {
              permissions: Reflect.get(body, 'permissions') as unknown,
              issuer: d.issuer,
              audience: d.audience,
            };
          }
          const result = await options.connectStore.connections(
            p,
            action,
            body,
          );
          try {
            const shape = {
              id,
              permissions: array(text, 12),
              created_at: timestamp,
            };
            if (action === 'create') return object(shape)(result);
            if (action === 'list')
              return object({
                items: array(
                  object({ ...shape, revoked_at: nullable(timestamp) }),
                  100,
                ),
              })(result);
            return object({ revoked: boolean })(result);
          } catch {
            throw new ApiError(
              500,
              'invalid_semantic_store_response',
              'unexpected',
              'Application storage returned an invalid response.',
            );
          }
        }
        try {
          validatePlanRequest(action, body);
        } catch {
          throw invalid();
        }
        const result = await options.connectStore.call(p, action, body);
        try {
          if (action === 'exercises') return planExerciseSearchDecoder(result);
          if (action === 'detail') {
            if (result === null || typeof result !== 'object')
              throw new Error('Invalid result');
            const item: unknown = Reflect.get(result, 'item');
            if (item === null)
              throw new ApiError(
                404,
                'not_found',
                'permanent_request',
                'Plan not found.',
              );
            return planDetailDecoder(item);
          }
          const decoded = planResultDecoder(result);
          if (decoded.status === 'conflict')
            throw new ApiError(
              409,
              'plan_conflict',
              'permanent_request',
              'The plan changed. Refresh and review a new preview.',
            );
          if (decoded.status === 'rejected')
            throw new ApiError(
              422,
              decoded.code,
              'permanent_request',
              'The requested plan change is not supported for these records.',
            );
          return decoded;
        } catch (error) {
          if (error instanceof ApiError) throw error;
          throw new ApiError(
            500,
            'invalid_semantic_store_response',
            'unexpected',
            'Application storage returned an invalid response.',
          );
        }
      },
    });
}
function invalid(): ApiError {
  return new ApiError(
    400,
    'invalid_request',
    'permanent_request',
    'Invalid plan request.',
  );
}
