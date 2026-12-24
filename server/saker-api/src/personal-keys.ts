// Personal access keys (migration 20261223110000_personal_access_keys.sql).
//
//   GET /api/v1/personal/summary   Authorization: Bearer skr_...
//
// A person makes a key in Saker for their own tools, such as Home Assistant. It reads one small
// summary of today and this week and nothing else: the key is not a session, no other route takes
// it, and this route takes no session. The database is asked with the key's SHA-256 through the
// restricted saker_semantic role; keys are never logged. Discovery advertises personal_keys_v1.
import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  restrictedSemanticRoleQuery,
  type SemanticRoleCheck,
  warnIfSemanticRoleReachesNet,
} from './connect-store.js';
import { semanticDatabaseOptions } from './connect-runtime.js';
import { ApiError } from './errors.js';
import { UnknownCallerLimit } from './load-limits.js';

export const personalKeysCapability = 'personal_keys_v1';
export const personalSummaryPath = '/api/v1/personal/summary';
const keyPattern = /^Bearer (skr_[A-Za-z0-9_-]{43})$/;

export interface PersonalKeyStore {
  /** The summary for the key with this SHA-256 (hex), or null for no such key. */
  summary(keyHash: string): Promise<unknown>;
}

export class PgPersonalKeyStore implements PersonalKeyStore {
  public constructor(private readonly db: Pick<Pool, 'query'>) {}
  public async summary(keyHash: string): Promise<unknown> {
    try {
      const answer = await this.db.query<{ result: unknown }>(
        'select saker_semantic.personal_key_summary($1) as result',
        [keyHash],
      );
      return answer.rows[0]?.result ?? null;
    } catch {
      throw new ApiError(
        503,
        'personal_summary_unavailable',
        'retryable_transport',
        'The summary is temporarily unavailable.',
      );
    }
  }
}

/** On wherever the restricted database is set up, unless switched off. */
export function personalKeysWanted(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const flag = env.SAKER_PERSONAL_KEYS_ENABLED;
  if (flag !== undefined && flag !== 'true' && flag !== 'false')
    throw new Error('SAKER_PERSONAL_KEYS_ENABLED must be true or false.');
  return (
    flag !== 'false' && (env.SAKER_SEMANTIC_DATABASE_URL?.trim() ?? '') !== ''
  );
}

/** Opens the restricted pool and checks its role and the summary function. */
export async function createPgPersonalKeyStore(
  databaseUrl: string | undefined,
  primaryIssuer?: URL,
): Promise<{ store: PgPersonalKeyStore; close: () => Promise<void> }> {
  const pool = new Pool({
    ...semanticDatabaseOptions(databaseUrl, primaryIssuer),
    max: 2,
  });
  pool.on('error', () => {
    /* Request errors are sanitized; never log driver messages. */
  });
  try {
    const role = await pool.query<SemanticRoleCheck>(
      restrictedSemanticRoleQuery,
    );
    warnIfSemanticRoleReachesNet(role.rows[0]);
    const ready = await pool.query<{ ready: boolean }>(
      "select coalesce(has_function_privilege(current_user,to_regprocedure('saker_semantic.personal_key_summary(text)'),'EXECUTE'),false) as ready",
    );
    if (role.rows[0]?.safe !== true || ready.rows[0]?.ready !== true)
      throw new Error('Unsafe or missing personal keys');
  } catch {
    await pool.end();
    throw new Error('Personal keys database is unavailable');
  }
  return { store: new PgPersonalKeyStore(pool), close: () => pool.end() };
}

export function registerPersonalKeyRoutes(
  app: FastifyInstance,
  store: PersonalKeyStore,
): void {
  const keyOf = (request: FastifyRequest) => {
    const key = keyPattern.exec(request.headers.authorization ?? '')?.[1];
    return key === undefined
      ? undefined
      : createHash('sha256').update(key).digest('hex');
  };
  const unknownKeys = new UnknownCallerLimit(3000);
  app.get(
    personalSummaryPath,
    {
      config: {
        // Per key: behind the host's proxy everyone shares one address. Made-up keys share
        // one hourly limit; a request without a key does no work.
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
          keyGenerator: (request: FastifyRequest) =>
            JSON.stringify(['personal_key', keyOf(request) ?? null]),
        },
      },
    },
    async (request, reply) => {
      const key = keyOf(request);
      if (key !== undefined) unknownKeys.check(key);
      const summary = key === undefined ? null : await store.summary(key);
      if (summary === null || typeof summary !== 'object')
        throw new ApiError(
          401,
          'personal_key_invalid',
          'authentication_required',
          'This key does not work. Make a new one in Saker.',
        );
      if (key !== undefined) unknownKeys.learn(key);
      return reply.header('cache-control', 'private, no-store').send(summary);
    },
  );
}
