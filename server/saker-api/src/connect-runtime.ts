import { Pool, type PoolConfig } from 'pg';
import {
  PgDelegatedExecutor,
  restrictedSemanticRoleQuery,
  type SemanticRoleCheck,
  warnIfSemanticRoleReachesNet,
} from './connect-store.js';

export function semanticDatabaseOptions(
  value: string | undefined,
  primaryIssuer?: URL,
): PoolConfig {
  let url: URL;
  try {
    url = new URL(value ?? '');
  } catch {
    throw new Error('Invalid semantic database configuration');
  }
  // "db" is the database's name inside the community kit's own Docker network.
  const local = ['localhost', '127.0.0.1', '[::1]', 'db'].includes(
    url.hostname,
  );
  let username: string;
  try {
    username = decodeURIComponent(url.username);
  } catch {
    throw new Error('Invalid semantic database configuration');
  }
  // Supavisor uses a project-qualified wire username to route IPv4 sessions.
  // It still authenticates as saker_semantic; the live role checks below remain mandatory.
  const project =
    primaryIssuer?.protocol === 'https:' &&
    /^\/auth\/v1\/?$/.test(primaryIssuer.pathname)
      ? /^([a-z]{20})\.supabase\.co$/.exec(primaryIssuer.hostname)?.[1]
      : undefined;
  const sessionPooler =
    project !== undefined &&
    username === 'saker_semantic.' + project &&
    /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) &&
    url.port === '5432' &&
    url.pathname === '/postgres';
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    (username !== 'saker_semantic' && !sessionPooler) ||
    !url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Semantic database must use its dedicated role');
  return {
    connectionString: url.toString(),
    ssl: local ? false : { rejectUnauthorized: true },
    max: 5,
    // Bound acquisition + SQL below the website's ten-second upstream budget.
    // A changeset's first run on a fresh backend compiles the change
    // functions and reads cold pages: a recipe preview measured 1.6 s in the
    // database alone, so 3 s left too little for connect and round trip.
    // PostgreSQL cancels an over-budget transaction; exact-ID retries remain safe.
    connectionTimeoutMillis: 1000,
    statement_timeout: 7000,
    query_timeout: 8000,
    // Keep warm backends (compiled functions) between an assistant's calls.
    idleTimeoutMillis: 300000,
  };
}

export async function createDelegatedExecutor(
  value: string | undefined,
  primaryIssuer?: URL,
): Promise<{ executor: PgDelegatedExecutor; close: () => Promise<void> }> {
  const pool = new Pool(semanticDatabaseOptions(value, primaryIssuer));
  pool.on('error', () => {
    /* Request errors are sanitized; never log driver messages. */
  });
  try {
    const check = await pool.query<SemanticRoleCheck>(
      restrictedSemanticRoleQuery,
    );
    warnIfSemanticRoleReachesNet(check.rows[0]);
    if (check.rows[0]?.safe !== true) throw new Error('Unsafe role');
  } catch {
    await pool.end();
    throw new Error('Restricted semantic database is unavailable');
  }
  return { executor: new PgDelegatedExecutor(pool), close: () => pool.end() };
}
