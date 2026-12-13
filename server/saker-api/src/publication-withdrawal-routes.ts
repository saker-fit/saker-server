import type { FastifyInstance, FastifyRequest } from 'fastify';
import { bearerTokenFromAuthorization, type AuthVerifier } from './auth.js';
import { ApiError, authenticationRequired } from './errors.js';
import type { AuthenticatedPrincipal } from './protocol.js';
import { publicationReadIsEmpty } from './publication-read-request.js';
import type {
  PublicationWithdrawalStore,
  PublicationVersionedWithdrawalStore,
} from './publication-withdrawal-store.js';
import { requireFirstParty } from './permissions.js';

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** Explicit owned synthetic composition only. Historical publication receipt is
 * separate from this monotone visibility withdrawal acknowledgment. */
export function registerPublicationWithdrawalRoutes(
  app: FastifyInstance,
  store: PublicationWithdrawalStore,
  verifier: AuthVerifier,
  versioned?: PublicationVersionedWithdrawalStore,
): void {
  app.register((scope, _options, done) => {
    const principals = new WeakMap<FastifyRequest, AuthenticatedPrincipal>();
    scope.addHook('onRequest', async (request, reply) => {
      void reply.header('cache-control', 'no-store');
      const principal = await verifier.verifyBearerToken(
        bearerTokenFromAuthorization(request.headers.authorization),
      );
      // Delegated or externally scoped tokens never act as the owner here.
      requireFirstParty(principal);
      if (
        !uuid.test(principal.subject) ||
        !uuid.test(principal.sessionId ?? '')
      )
        throw authenticationRequired('invalid_subject');
      principals.set(request, principal);
    });
    const principalFor = (request: FastifyRequest): AuthenticatedPrincipal => {
      const principal = principals.get(request);
      if (principal === undefined) throw authenticationRequired();
      return principal;
    };
    const versionedFor = (): PublicationVersionedWithdrawalStore => {
      if (versioned === undefined)
        throw new ApiError(
          400,
          'invalid_publication_withdrawal_request',
          'permanent_request',
          'Invalid publication withdrawal request.',
        );
      return versioned;
    };
    interface Target {
      Params: { postId: string };
      Querystring: { withdrawal_version?: string };
    }
    const target = (request: FastifyRequest<Target>) => {
      if (
        !uuid.test(request.params.postId) ||
        Object.keys(request.query).some(
          (key) => key !== 'withdrawal_version',
        ) ||
        (request.query.withdrawal_version !== undefined &&
          (request.query.withdrawal_version !== '2' ||
            versioned === undefined)) ||
        !publicationReadIsEmpty(request)
      )
        throw new ApiError(
          400,
          'invalid_publication_withdrawal_request',
          'permanent_request',
          'Invalid publication withdrawal request.',
        );
      return {
        post: request.params.postId,
        wireVersion:
          request.query.withdrawal_version === '2'
            ? (2 as const)
            : (1 as const),
      };
    };
    scope.delete<Target>(
      '/api/v1/social-publications/:postId',
      { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
      async (request) => {
        const { post, wireVersion } = target(request),
          principal = principalFor(request);
        return receipt(
          await (wireVersion === 2
            ? versionedFor().withdrawV2(principal, post)
            : store.withdraw(principal, post)),
          post,
          principal.subject,
          wireVersion,
        );
      },
    );
    scope.get<Target>(
      '/api/v1/social-publications/:postId/withdrawal',
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (request) => {
        const { post, wireVersion } = target(request),
          principal = principalFor(request);
        return receipt(
          await (wireVersion === 2
            ? versionedFor().withdrawalStatusV2(principal, post)
            : store.withdrawalStatus(principal, post)),
          post,
          principal.subject,
          wireVersion,
        );
      },
    );
    done();
  });
}
function receipt(
  raw: unknown,
  post: string,
  owner: string,
  wireVersion: 1 | 2,
): unknown {
  const keys = [
    'withdrawal_version',
    'publication_revision',
    'actor_id',
    'post_id',
    'withdrawal_id',
    'withdrawn_at',
  ];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const candidate = raw as Record<string, unknown>;
  const value = Object.fromEntries(keys.map((key) => [key, candidate[key]]));
  if (
    Object.keys(candidate).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(candidate, key)) ||
    value.withdrawal_version !== wireVersion ||
    !(wireVersion === 1
      ? value.publication_revision === 2
      : Number.isInteger(value.publication_revision) &&
        (value.publication_revision as number) >= 2 &&
        (value.publication_revision as number) <= 2147483648) ||
    value.post_id !== post ||
    typeof value.actor_id !== 'string' ||
    !uuid.test(value.actor_id) ||
    typeof value.withdrawal_id !== 'string' ||
    !uuid.test(value.withdrawal_id) ||
    new Set([owner, post, value.actor_id, value.withdrawal_id]).size !== 4 ||
    typeof value.withdrawn_at !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.withdrawn_at) ||
    Number.isNaN(Date.parse(value.withdrawn_at)) ||
    new Date(value.withdrawn_at).toISOString() !== value.withdrawn_at
  )
    invalid();
  return value;
}
function invalid(): never {
  throw new ApiError(
    502,
    'invalid_publication_withdrawal_response',
    'unexpected',
    'Publication withdrawal is unavailable.',
  );
}
