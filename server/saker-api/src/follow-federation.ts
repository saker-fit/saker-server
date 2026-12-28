// Following people on other Saker servers, version 1 (self-hosted servers).
//
// This worker only moves messages. Every rule lives in the database functions
// in supabase/migrations/20261208100000_follow_federation.sql:
//   - it delivers a new follow to the other server,
//   - it calls another server back to confirm a follow that server announced,
//   - it fetches the posts each accepted follow is allowed to see.
// It never uses the service-role key. It reaches this server's own database
// as the Saker API's restricted database role, and other servers through
// their Saker API with one token per follow. No federation function can be
// run by an anonymous caller of the Data API.
import { lookup as dnsLookup, Resolver } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

import { Pool, type PoolConfig } from 'pg';

import { isPublicAddress } from './public-address.js';

export const followFederationCapability = 'follow_federation_v1';

const maximumResponseBytes = 1_048_576;
const requestTimeoutMilliseconds = 6_000;
const totalDeadlineMilliseconds = 8_000;
/**
 * Each kind of work gets this long in one pass; the rest waits for the next
 * pass. One kind running out of time never takes time from another.
 */
const stageBudgetMilliseconds = 20_000;
/** How many servers are worked on at the same time. */
const serversAtOnce = 8;
/** A server that failed is left alone this long. */
const restAfterFailureMilliseconds = 300_000;
/** Follow requests checked the moment they arrive, at most this many at once. */
const checksAtOnce = 16;
const originPattern = /^https?:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/;

export interface FollowFederationSettings {
  readonly enabled: boolean;
  /** This server's public address, for example https://fit.example.com. */
  readonly origin: string;
  readonly intervalMilliseconds: number;
  /** Test servers on one machine only: allow http and private addresses. */
  readonly allowPrivate: boolean;
}

/** Reads the settings. Error messages name variables, never their values. */
export function loadFollowFederationSettings(
  env: NodeJS.ProcessEnv = process.env,
): FollowFederationSettings | undefined {
  const flag = env.SAKER_FOLLOW_FEDERATION_ENABLED;
  if (flag !== undefined && flag !== 'true' && flag !== 'false')
    throw new Error('SAKER_FOLLOW_FEDERATION_ENABLED must be true or false.');
  if (flag !== 'true') return undefined;
  const origin = (env.SAKER_CANONICAL_ORIGIN ?? '').trim();
  const allowPrivateFlag = env.SAKER_FOLLOW_FEDERATION_ALLOW_PRIVATE;
  if (
    allowPrivateFlag !== undefined &&
    allowPrivateFlag !== 'true' &&
    allowPrivateFlag !== 'false'
  )
    throw new Error(
      'SAKER_FOLLOW_FEDERATION_ALLOW_PRIVATE must be true or false.',
    );
  const allowPrivate = allowPrivateFlag === 'true';
  if (!originPattern.test(origin))
    throw new Error('SAKER_CANONICAL_ORIGIN is required for federation.');
  if (!allowPrivate && !origin.startsWith('https://'))
    throw new Error('Federation needs an https SAKER_CANONICAL_ORIGIN.');
  const seconds = env.SAKER_FOLLOW_FEDERATION_INTERVAL_SECONDS?.trim();
  if (
    seconds !== undefined &&
    seconds !== '' &&
    !/^[1-9][0-9]{0,3}$/.test(seconds)
  )
    throw new Error(
      'SAKER_FOLLOW_FEDERATION_INTERVAL_SECONDS must be a whole number from 1 to 9999.',
    );
  return Object.freeze({
    enabled: true,
    origin,
    intervalMilliseconds:
      Number(seconds === undefined || seconds === '' ? '30' : seconds) * 1000,
    allowPrivate,
  });
}

/**
 * The federation functions in this server's database. Each name is one of
 * the saker_fed.api_ functions; arguments are passed by name.
 */
export interface FollowFederationDatabase {
  call(
    name: FederationFunction,
    parameters: Record<string, unknown>,
  ): Promise<unknown>;
  close(): Promise<void>;
}

/** What each function returns: a list of rows, one value, or nothing. */
const federationFunctions = {
  request_follow: 'value',
  confirm: 'value',
  pull: 'value',
  unfollow: 'none',
  like: 'value',
  comment: 'value',
  post: 'value',
  viewer_post: 'value',
  viewer_pending_comments: 'rows',
  worker_following: 'rows',
  worker_following_result: 'none',
  worker_unverified: 'rows',
  worker_verified: 'none',
  worker_outbox: 'rows',
  worker_outbox_result: 'none',
  // Clubs across servers (club-federation.ts, 20261213120000_club_federation.sql).
  club_confirm: 'value',
  club_viewer_route: 'value',
  club_viewer_totals: 'value',
  club_viewer_after: 'none',
  club_worker_memberships: 'rows',
  club_worker_membership_result: 'none',
  club_worker_departures: 'rows',
  club_worker_departure_result: 'none',
  club_directory: 'value',
  club_lookup: 'value',
  club_request_join: 'value',
  club_worker_unverified: 'rows',
  club_worker_verified: 'none',
  club_sync: 'value',
  club_leave: 'none',
  club_call: 'value',
} as const;
export type FederationFunction = keyof typeof federationFunctions;

/** Builds the one SQL statement for a call. Names come from fixed lists only. */
export function federationStatement(
  name: FederationFunction,
  parameters: Record<string, unknown>,
): { text: string; values: unknown[] } {
  const names = Object.keys(parameters);
  for (const parameter of names)
    if (!/^p_[a-z_]{1,30}$/.test(parameter)) throw new Error('bad_parameter');
  const values = names.map((parameter) => {
    const value = parameters[parameter];
    // jsonb arguments travel as text.
    return typeof value === 'object' && value !== null
      ? JSON.stringify(value)
      : value;
  });
  const call = `saker_fed.api_${name}(${names
    .map((parameter, index) => `${parameter} => $${String(index + 1)}`)
    .join(', ')})`;
  const kind = federationFunctions[name];
  const text =
    kind === 'rows'
      ? `select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as result from ${call} t`
      : kind === 'value'
        ? `select to_jsonb(${call}) as result`
        : `select ${call}`;
  return { text, values };
}

/**
 * Connection settings for the Saker API's restricted database role. On a
 * self-hosted server the database is a container on the same private
 * network, so only there is an unencrypted connection accepted.
 */
function federationDatabaseOptions(value: string | undefined): PoolConfig {
  let url: URL;
  try {
    url = new URL(value ?? '');
  } catch {
    throw new Error('SAKER_SEMANTIC_DATABASE_URL is required for federation.');
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.username ||
    !url.password ||
    url.search ||
    url.hash
  )
    throw new Error('SAKER_SEMANTIC_DATABASE_URL is malformed.');
  const local = ['localhost', '127.0.0.1', '[::1]', 'db'].includes(
    url.hostname,
  );
  return {
    connectionString: url.toString(),
    ssl: local ? false : { rejectUnauthorized: true },
    max: 3,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15_000,
    query_timeout: 20_000,
    idleTimeoutMillis: 30_000,
  };
}

/** Opens the database and refuses a role that could do more than intended. */
export async function createPgFollowFederationDatabase(
  databaseUrl: string | undefined,
): Promise<FollowFederationDatabase> {
  const pool = new Pool(federationDatabaseOptions(databaseUrl));
  pool.on('error', () => {
    /* Never log driver messages: they can carry connection details. */
  });
  try {
    const check = await pool.query<{ safe: boolean }>(
      `select current_user = 'saker_semantic'
          and not r.rolsuper and not r.rolbypassrls and not r.rolcreaterole
          and has_function_privilege(current_user, 'saker_fed.api_pull(text)', 'EXECUTE')
          and not has_table_privilege(current_user, 'saker_fed.settings', 'SELECT') as safe
         from pg_roles r where r.rolname = current_user`,
    );
    if (check.rows[0]?.safe !== true) throw new Error('unsafe');
  } catch {
    await pool.end();
    throw new Error('Federation database is unavailable or its role is unsafe');
  }
  return {
    async call(name, parameters) {
      const statement = federationStatement(name, parameters);
      const answer = await pool.query<{ result: unknown }>(statement);
      return answer.rows[0]?.result ?? null;
    },
    close: () => pool.end(),
  };
}

export interface JsonExchange {
  readonly status: number;
  readonly body: unknown;
}

/** One JSON request. Implementations must refuse redirects. */
export type JsonTransport = (
  url: URL,
  options: {
    readonly method: 'GET' | 'POST';
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
  },
) => Promise<JsonExchange>;

const resolutionTimeoutMilliseconds = 5_000;

/**
 * Every address of another server's name, IPv4 first. Asks the name servers directly:
 * the system lookup holds one of the process's few worker threads until the other side
 * answers, and everything else here needs those threads too.
 */
export async function resolveServerName(
  host: string,
  nameServers?: readonly string[],
): Promise<string[]> {
  const resolver = new Resolver({ timeout: 2_000, tries: 2 });
  if (nameServers !== undefined) resolver.setServers(nameServers);
  const deadline = setTimeout(() => {
    resolver.cancel();
  }, resolutionTimeoutMilliseconds);
  try {
    const answers = await Promise.allSettled([
      resolver.resolve4(host),
      resolver.resolve6(host),
    ]);
    return answers.flatMap((answer) =>
      answer.status === 'fulfilled' ? answer.value : [],
    );
  } finally {
    clearTimeout(deadline);
  }
}

/**
 * The transport for other servers. The name is resolved once, every address
 * must be a public one, and the connection goes to exactly the address that
 * was checked, so a name cannot change between the check and the request.
 */
export function createGuardedTransport(allowPrivate: boolean): JsonTransport {
  return async (url, options) => {
    if (
      url.protocol !== 'https:' &&
      !(allowPrivate && url.protocol === 'http:')
    )
      throw new Error('refused_scheme');
    if (url.username !== '' || url.password !== '')
      throw new Error('refused_credentials');
    const host = url.hostname;
    let addresses: string[];
    if (isIP(host) !== 0) addresses = [host];
    // Test servers may be named only on this machine (localhost, a hosts file).
    else if (allowPrivate)
      addresses = (await dnsLookup(host, { all: true })).map(
        (entry) => entry.address,
      );
    else addresses = await resolveServerName(host);
    if (addresses.length === 0) throw new Error('resolution_failed');
    if (!allowPrivate && !addresses.every(isPublicAddress))
      throw new Error('address_refused');
    const [address] = addresses;
    if (address === undefined) throw new Error('resolution_failed');
    const family = isIP(address);
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    return await new Promise<JsonExchange>((resolve, reject) => {
      // A hard limit on the whole exchange. The socket timeout alone only
      // catches silence, not a server that answers one byte at a time.
      const deadline = setTimeout(() => {
        request.destroy(new Error('deadline'));
      }, totalDeadlineMilliseconds);
      const request = send(
        url,
        {
          method: options.method,
          headers: {
            ...options.headers,
            ...(options.body === undefined
              ? {}
              : { 'content-length': String(Buffer.byteLength(options.body)) }),
          },
          timeout: requestTimeoutMilliseconds,
          // Connect to the address that was checked, whatever the name says now.
          lookup: (_name, lookupOptions, callback) => {
            const respond = callback as (
              error: Error | null,
              result: string | readonly { address: string; family: number }[],
              family?: number,
            ) => void;
            if (typeof lookupOptions === 'object' && lookupOptions.all === true)
              respond(null, [{ address, family }]);
            else respond(null, address, family);
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > maximumResponseBytes) {
              request.destroy(new Error('response_too_large'));
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => {
            const status = response.statusCode ?? 0;
            const text = Buffer.concat(chunks).toString('utf8');
            let body: unknown;
            try {
              body = text === '' ? null : (JSON.parse(text) as unknown);
            } catch {
              body = undefined;
            }
            resolve({ status, body });
          });
          response.on('error', reject);
        },
      );
      request.on('timeout', () => request.destroy(new Error('timeout')));
      request.on('error', reject);
      request.on('close', () => {
        clearTimeout(deadline);
      });
      if (options.body !== undefined) request.write(options.body);
      request.end();
    });
  };
}

interface FollowingWork {
  readonly following_id: string;
  readonly status: 'requesting' | 'waiting' | 'accepted' | 'leaving';
  readonly token: string;
  readonly origin: string;
  readonly target: string;
  readonly follower: string;
  readonly follower_id: string;
}

export interface UnverifiedWork {
  readonly token: string;
  readonly origin: string;
  readonly follower: string;
  readonly follower_id: string;
  readonly target: string;
}

/**
 * Whether a server's API address belongs to it: the same scheme, and its
 * own host or a subdomain of it (Saker Cloud answers at api.saker.fit for
 * saker.fit). Otherwise a hostile discovery document could send this
 * server's requests, with a follow's token, to any address it likes.
 */
export function apiBelongsToOrigin(base: string, origin: string): boolean {
  if (!/^https?:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/api\/v1$/.test(base))
    return false;
  let api: URL;
  let home: URL;
  try {
    api = new URL(base);
    home = new URL(origin);
  } catch {
    return false;
  }
  return (
    api.protocol === home.protocol &&
    (api.host === home.host || api.hostname.endsWith(`.${home.hostname}`))
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface FollowFederationWorker {
  /** One pass over all pending work. Never throws. */
  runOnce(): Promise<void>;
  /**
   * Calls a server back about a follow request it just sent, without
   * waiting for the next pass. Returns at once.
   */
  checkNow(request: UnverifiedWork): void;
  /**
   * One post in full from the server it lives on, for a person here who
   * follows its author. Undefined when that server refuses or cannot be
   * reached. The answer is cleaned with [cleanRemotePost].
   */
  fetchPost(
    origin: string,
    token: string,
    postId: string,
  ): Promise<Record<string, unknown> | undefined>;
  start(): void;
  stop(): void;
}

/** The things one server may ask of another, by their address segment. */
export const federationOperations = {
  'request-follow': 'request_follow',
  confirm: 'confirm',
  pull: 'pull',
  unfollow: 'unfollow',
  like: 'like',
  comment: 'comment',
  post: 'post',
} as const satisfies Record<string, FederationFunction>;
export type FederationOperation = keyof typeof federationOperations;

export function createFollowFederationWorker(
  settings: FollowFederationSettings,
  options: {
    /** This server's own database. */
    readonly database: FollowFederationDatabase;
    /** Calls to other servers. */
    readonly remote?: JsonTransport;
    readonly log?: (message: string) => void;
  },
): FollowFederationWorker {
  const remote =
    options.remote ?? createGuardedTransport(settings.allowPrivate);
  const log = options.log ?? (() => undefined);
  const remoteApis = new Map<string, { base: string; at: number }>();

  const localRpc = (
    name: FederationFunction,
    parameters: Record<string, unknown>,
  ) => options.database.call(name, parameters);

  /**
   * Where the other server's Saker API is, read from its discovery document
   * at its public address.
   */
  async function remoteApi(origin: string): Promise<string> {
    if (!originPattern.test(origin) || origin === settings.origin)
      throw new Error('refused_origin');
    const cached = remoteApis.get(origin);
    if (cached !== undefined && Date.now() - cached.at < 3_600_000)
      return cached.base;
    const exchange = await remote(new URL(`${origin}/.well-known/saker`), {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
    const body = exchange.body;
    if (exchange.status !== 200 || !isRecord(body))
      throw new Error('discovery_failed');
    const base = body.api_base_uri;
    if (
      body.canonical_origin !== origin ||
      typeof base !== 'string' ||
      !apiBelongsToOrigin(base, origin) ||
      !Array.isArray(body.capabilities) ||
      !body.capabilities.includes(followFederationCapability)
    )
      throw new Error('discovery_refused');
    if (remoteApis.size > 2000) remoteApis.clear();
    remoteApis.set(origin, { base, at: Date.now() });
    return base;
  }

  const remoteRpc = async (
    origin: string,
    operation: FederationOperation,
    parameters: Record<string, unknown>,
  ): Promise<unknown> => {
    const base = await remoteApi(origin);
    const exchange = await remote(
      new URL(`${base}/follow-federation/${operation}`),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(parameters),
      },
    );
    if (exchange.status < 200 || exchange.status >= 300)
      throw new Error(`status_${String(exchange.status)}`);
    return isRecord(exchange.body) ? exchange.body.result : undefined;
  };

  async function handleFollowing(work: FollowingWork): Promise<boolean> {
    const report = (outcome: string, answer?: unknown) =>
      localRpc('worker_following_result', {
        p_following_id: work.following_id,
        p_outcome: outcome,
        p_answer: answer ?? null,
      });
    try {
      if (work.status === 'requesting') {
        const answer = await remoteRpc(work.origin, 'request-follow', {
          p_follower: work.follower,
          p_follower_id: work.follower_id,
          p_follower_origin: settings.origin,
          p_target: work.target,
          p_token: work.token,
        });
        if (!isRecord(answer) || answer.ok !== true) throw new Error('refused');
        await report('delivered');
      } else if (work.status === 'leaving') {
        await remoteRpc(work.origin, 'unfollow', {
          p_token: work.token,
        });
        await report('delivered');
      } else {
        const answer = await remoteRpc(work.origin, 'pull', {
          p_token: work.token,
        });
        if (!isRecord(answer) || typeof answer.status !== 'string')
          throw new Error('bad_answer');
        await report('pulled', answer);
      }
      return true;
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'error';
      await report('failed', { error: reason.slice(0, 100) }).catch(
        () => undefined,
      );
      return false;
    }
  }

  async function handleUnverified(work: UnverifiedWork): Promise<boolean> {
    let confirmed = false;
    let reached = true;
    try {
      confirmed =
        (await remoteRpc(work.origin, 'confirm', {
          p_follower: work.follower,
          p_follower_id: work.follower_id,
          p_target: work.target,
          p_target_origin: settings.origin,
          p_token: work.token,
        })) === true;
    } catch {
      // A server that just asked to follow someone can be reached. One that
      // cannot is refused, so made-up requests never pile up; a real person
      // can simply follow again.
      reached = false;
    }
    await localRpc('worker_verified', {
      p_token: work.token,
      p_confirmed: confirmed,
    });
    return reached;
  }

  interface OutboxWork {
    readonly kind: 'like' | 'comment' | 'leave';
    readonly id: string | null;
    readonly token: string;
    readonly origin: string;
    readonly post_id: string;
    readonly liked: boolean | null;
    readonly body: string | null;
  }

  /** Delivers one like or comment to the server the post lives on. */
  async function handleOutbox(work: OutboxWork): Promise<boolean> {
    let outcome: 'delivered' | 'refused' | 'failed';
    try {
      if (work.kind === 'leave') {
        await remoteRpc(work.origin, 'unfollow', {
          p_token: work.token,
        });
        outcome = 'delivered';
      } else {
        const answer =
          work.kind === 'like'
            ? await remoteRpc(work.origin, 'like', {
                p_token: work.token,
                p_post_id: work.post_id,
                p_liked: work.liked === true,
              })
            : await remoteRpc(work.origin, 'comment', {
                p_token: work.token,
                p_post_id: work.post_id,
                p_body: work.body ?? '',
                // The outbox row's id, so a repeated delivery adds nothing.
                p_client_id: work.id,
              });
        outcome =
          isRecord(answer) && answer.ok === true ? 'delivered' : 'refused';
      }
    } catch {
      outcome = 'failed';
    }
    await localRpc('worker_outbox_result', {
      p_kind: work.kind,
      p_id: work.id,
      p_outcome: outcome,
      p_token: work.kind === 'leave' ? work.token : null,
    });
    return outcome !== 'failed';
  }

  let running = false;
  let timer: NodeJS.Timeout | undefined;
  /** Servers that failed lately, and until when they are left alone. */
  const resting = new Map<string, number>();

  function isResting(origin: string): boolean {
    const until = resting.get(origin);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    resting.delete(origin);
    return false;
  }

  function rest(origin: string): void {
    if (resting.size > 5000) resting.clear();
    resting.set(origin, Date.now() + restAfterFailureMilliseconds);
  }

  interface Work {
    readonly origin: string;
  }

  /**
   * One kind of work: several servers at the same time, one request at a
   * time to each, and a server that fails is left alone for a while.
   */
  async function stage(
    name: FederationFunction,
    handle: (work: Work) => Promise<boolean>,
    /** What to do with work for a resting server, when not simply waiting. */
    whileResting?: (work: Work) => Promise<void>,
  ): Promise<void> {
    const startedAt = Date.now();
    let list: unknown;
    try {
      list = await localRpc(name, { p_limit: 40 });
    } catch {
      // The database's own message can carry details; say only what failed.
      log(`Federation ${name} failed: database error`);
      return;
    }
    if (!Array.isArray(list)) return;
    const byOrigin = new Map<string, Work[]>();
    for (const work of list as Work[]) {
      const queue = byOrigin.get(work.origin);
      if (queue === undefined) byOrigin.set(work.origin, [work]);
      else queue.push(work);
    }
    const queues = [...byOrigin.entries()];
    const next = async (): Promise<void> => {
      for (;;) {
        const entry = queues.shift();
        if (entry === undefined) return;
        const [origin, works] = entry;
        for (const work of works) {
          if (Date.now() - startedAt > stageBudgetMilliseconds) return;
          if (isResting(origin)) {
            if (whileResting === undefined) break;
            await whileResting(work).catch(() => undefined);
            continue;
          }
          let fine: boolean;
          try {
            fine = await handle(work);
          } catch {
            fine = false;
          }
          if (!fine) rest(origin);
        }
      }
    };
    await Promise.all(Array.from({ length: serversAtOnce }, () => next()));
  }

  async function runOnce(): Promise<void> {
    if (running) return;
    running = true;
    try {
      await stage(
        'worker_unverified',
        (work) => handleUnverified(work as UnverifiedWork),
        (work) => refuse(work as UnverifiedWork),
      );
      await stage('worker_outbox', (work) => handleOutbox(work as OutboxWork));
      await stage('worker_following', (work) =>
        handleFollowing(work as FollowingWork),
      );
    } finally {
      running = false;
    }
  }

  let checking = 0;

  /** Drops a follow request whose server cannot be reached right now. */
  const refuse = async (request: UnverifiedWork): Promise<void> => {
    await localRpc('worker_verified', {
      p_token: request.token,
      p_confirmed: false,
    });
  };

  return {
    runOnce,
    async fetchPost(origin, token, postId) {
      if (isResting(origin)) return undefined;
      try {
        const answer = await remoteRpc(origin, 'post', {
          p_token: token,
          p_post_id: postId,
        });
        if (!isRecord(answer) || answer.ok !== true) return undefined;
        return cleanRemotePost(answer, origin);
      } catch {
        return undefined;
      }
    },
    checkNow(request) {
      // A server that just failed is not asked again so soon, and requests
      // in its name are not kept waiting.
      if (isResting(request.origin)) {
        void refuse(request).catch(() => undefined);
        return;
      }
      // Too many at once: the next pass picks this one up instead.
      if (checking >= checksAtOnce) return;
      checking += 1;
      void handleUnverified(request)
        .then((reached) => {
          if (!reached) rest(request.origin);
        })
        .catch(() => undefined)
        .finally(() => {
          checking -= 1;
        });
    },
    start() {
      if (timer !== undefined) return;
      timer = setInterval(() => void runOnce(), settings.intervalMilliseconds);
      timer.unref();
      void runOnce();
    },
    stop() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    },
  };
}

/**
 * Keeps what a full post from another server may carry, so a faulty or
 * hostile server cannot hand the app pictures from elsewhere, huge text or
 * deep nesting. Rules on what may be seen are the other server's; this only
 * bounds the shape.
 */
export function cleanRemotePost(
  answer: Record<string, unknown>,
  origin: string,
): Record<string, unknown> | undefined {
  const post = answer.post;
  if (!isRecord(post)) return undefined;
  const fromOrigin = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.length <= 2000 &&
    value.startsWith(`${origin}/`);
  const bounded = (value: unknown, depth: number): unknown => {
    if (typeof value === 'string') return value.slice(0, 2000);
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'boolean' || value === null) return value;
    if (depth >= 6) return null;
    if (Array.isArray(value))
      return value.slice(0, 200).map((item) => bounded(item, depth + 1));
    if (isRecord(value)) {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value).slice(0, 80)) {
        if (key.length > 64) continue;
        // Links of any kind come only from the post's own server.
        if (/url|image|avatar/i.test(key)) {
          if (Array.isArray(item))
            out[key] = item.filter(fromOrigin).slice(0, 10);
          else if (fromOrigin(item)) out[key] = item;
          continue;
        }
        out[key] = bounded(item, depth + 1);
      }
      return out;
    }
    return null;
  };
  const cleaned = bounded(post, 0) as Record<string, unknown>;
  if (
    typeof cleaned.post_id !== 'string' ||
    typeof cleaned.post_date !== 'string'
  )
    return undefined;
  const comments = Array.isArray(answer.comments) ? answer.comments : [];
  const activity = cleanRemoteActivity(answer.activity);
  return {
    post: cleaned,
    ...(activity === undefined ? {} : { activity }),
    comments: comments
      .filter(isRecord)
      .slice(0, 200)
      .map((comment) => ({
        id: typeof comment.id === 'string' ? comment.id.slice(0, 64) : '',
        parent_comment_id:
          typeof comment.parent_comment_id === 'string'
            ? comment.parent_comment_id.slice(0, 64)
            : null,
        author:
          typeof comment.author === 'string'
            ? comment.author.slice(0, 120)
            : 'Someone',
        display_name:
          typeof comment.display_name === 'string'
            ? comment.display_name.slice(0, 80)
            : null,
        body:
          typeof comment.body === 'string' ? comment.body.slice(0, 1000) : '',
        created_at:
          typeof comment.created_at === 'string' &&
          !Number.isNaN(Date.parse(comment.created_at))
            ? comment.created_at
            : null,
        like_count:
          typeof comment.like_count === 'number' &&
          Number.isFinite(comment.like_count)
            ? Math.max(0, Math.min(1_000_000, Math.trunc(comment.like_count)))
            : 0,
        mine: comment.mine === true,
      }))
      .filter((comment) => comment.id !== '' && comment.created_at !== null),
  };
}

/** Most samples per series a run from another server may carry. */
const remoteSamplesPerSeries = 5000;

/**
 * Keeps the map and the numbers under an activity post from another server
 * (splits, graphs, laps and records), each by name and shape. Anything else,
 * and any series or point of the wrong kind, is dropped. Undefined when
 * nothing usable is left, as from a server that sends none.
 */
export function cleanRemoteActivity(
  value: unknown,
): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const number = (item: unknown): number | undefined =>
    typeof item === 'number' && Number.isFinite(item) ? item : undefined;
  const out: Record<string, unknown> = {};

  const details = value.details;
  if (isRecord(details)) {
    const cleaned: Record<string, unknown> = {};
    const streams = details.streams;
    if (isRecord(streams)) {
      const series: Record<string, number[]> = {};
      for (const key of ['t', 'dist', 'speed', 'elev', 'hr']) {
        const raw = streams[key];
        if (!Array.isArray(raw) || raw.length > remoteSamplesPerSeries)
          continue;
        // A gap in a series is kept as a gap, so the series stay aligned.
        series[key] = raw.map((item) => number(item) ?? null) as number[];
      }
      if (Object.keys(series).length > 0) cleaned.streams = series;
    }
    const gain = number(details.elevation_gain_m);
    if (gain !== undefined) cleaned.elevation_gain_m = gain;
    if (Array.isArray(details.laps)) {
      cleaned.laps = details.laps
        .filter(isRecord)
        .slice(0, 500)
        .map((lap) => {
          const kept: Record<string, number> = {};
          for (const key of [
            'index',
            'start_offset_s',
            'duration_s',
            'distance_m',
            'avg_speed_mps',
            'elevation_gain_m',
            'avg_hr',
            'max_hr',
          ]) {
            const item = number(lap[key]);
            if (item !== undefined) kept[key] = item;
          }
          return kept;
        });
    }
    if (Array.isArray(details.best_efforts)) {
      cleaned.best_efforts = details.best_efforts
        .filter(isRecord)
        .slice(0, 50)
        .flatMap((effort) => {
          const meters = number(effort.meters);
          const seconds = number(effort.seconds);
          if (typeof effort.label !== 'string' || meters === undefined)
            return [];
          if (seconds === undefined) return [];
          const rank = number(effort.rank);
          return [
            {
              label: effort.label.slice(0, 40),
              meters,
              seconds,
              rank:
                rank !== undefined && rank >= 1 && rank <= 3
                  ? Math.trunc(rank)
                  : null,
            },
          ];
        });
    }
    if (Object.keys(cleaned).length > 0) out.details = cleaned;
  }

  const route = value.route;
  if (isRecord(route) && Array.isArray(route.segments)) {
    let points = 0;
    const segments: number[][][] = [];
    for (const raw of route.segments.slice(0, 100)) {
      if (!Array.isArray(raw)) continue;
      const segment: number[][] = [];
      for (const point of raw) {
        if (points >= 5000) break;
        if (!Array.isArray(point) || point.length !== 2) continue;
        const lat = number(point[0]);
        const lng = number(point[1]);
        if (lat === undefined || lng === undefined) continue;
        if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
        segment.push([lat, lng]);
        points += 1;
      }
      if (segment.length >= 2) segments.push(segment);
    }
    if (segments.length > 0) {
      out.route = {
        style:
          typeof route.style === 'string' &&
          /^[a-z][a-z0-9_]{0,31}$/.test(route.style)
            ? route.style
            : null,
        segments,
      };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
