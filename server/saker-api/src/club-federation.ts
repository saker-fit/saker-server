// Clubs across Saker servers, version 1.
//
// Like following across servers (follow-federation.ts), this worker only moves messages. Every
// rule lives in the database functions of
// supabase/migrations/20261213120000_club_federation.sql:
//   - it delivers a new join request to the club's server, and tells it when someone leaves,
//   - it calls another server back to confirm a join request that server announced,
//   - it checks each membership now and then, sending the member's month totals when they let
//     their activity count, and records the club's answer,
//   - it forwards a member's request (open the club, post, report, ...) to the club's server and
//     brings the answer back.
// It reaches this server's database as the Saker API's restricted role and other servers
// through their Saker API, with one token per membership, over the same guarded transport.
import {
  createGuardedTransport,
  isRecord,
  type FederationFunction,
  type FollowFederationDatabase,
  type FollowFederationSettings,
  type JsonTransport,
} from './follow-federation.js';

export const clubFederationCapability = 'club_federation_v1';

const originPattern = /^https?:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/;
const hostPattern =
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+(:[0-9]{1,5})?$/;
const stageBudgetMilliseconds = 20_000;
const serversAtOnce = 8;
const restAfterFailureMilliseconds = 300_000;
const checksAtOnce = 16;

/** The things one server may ask of another about clubs, by their address segment. */
export const clubOperations = {
  'request-join': 'club_request_join',
  confirm: 'club_confirm',
  sync: 'club_sync',
  leave: 'club_leave',
  call: 'club_call',
  directory: 'club_directory',
  lookup: 'club_lookup',
} as const satisfies Record<string, FederationFunction>;
export type ClubOperation = keyof typeof clubOperations;

/** What a member may ask of the club's server through their own server. */
export const clubViewerOperations = [
  'club',
  'posts',
  'members',
  'expedition',
  'create_post',
  'delete_post',
  'set_membership',
  'report',
  'block',
] as const;
export type ClubViewerOperation = (typeof clubViewerOperations)[number];

export interface ClubUnverifiedWork {
  readonly token: string;
  readonly origin: string;
  readonly member: string;
  readonly member_id: string;
  readonly club_id: string;
}

interface MembershipWork {
  readonly membership_id: string;
  readonly status: 'requesting' | 'waiting' | 'member' | 'leaving';
  readonly token: string;
  readonly origin: string;
  readonly club_id: string;
  readonly member: string;
  readonly member_id: string;
  readonly display_name: string | null;
  readonly invite_code: string | null;
  readonly share_activity: boolean;
  readonly totals: unknown;
}

interface DepartureWork {
  readonly token: string;
  readonly origin: string;
}

export interface ClubFederationWorker {
  /** One pass over all pending work. Never throws. */
  runOnce(): Promise<void>;
  /** Calls a server back about a join request it just sent. Returns at once. */
  checkNow(request: ClubUnverifiedWork): void;
  /**
   * Asks another server's club federation API. Undefined when that server refuses, answers
   * something malformed or cannot be reached.
   */
  ask(
    origin: string,
    operation: ClubOperation,
    parameters: Record<string, unknown>,
  ): Promise<unknown>;
  start(): void;
  stop(): void;
}

/** A server address as people type it (saker.fit, https://saker.fit/) as an origin. */
export function clubServerOrigin(
  server: string,
  ownOrigin: string,
): string | undefined {
  const host = server
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  if (!hostPattern.test(host) || /\.[0-9]+(?::[0-9]+)?$/.test(host))
    return undefined;
  const scheme = ownOrigin.startsWith('http://') ? 'http://' : 'https://';
  const origin = `${scheme}${host}`
    .replace(/^https:\/\/([^:]+):443$/, 'https://$1')
    .replace(/^http:\/\/([^:]+):80$/, 'http://$1');
  if (origin === ownOrigin || !originPattern.test(origin)) return undefined;
  return origin;
}

/**
 * Bounds what a club's server answered (any shape, no deeper than 6 levels, no long text, no
 * links except to that server), before it reaches this server's database or the app. What may
 * be seen is the club's server's rule; this only bounds the shape.
 */
export function boundClubAnswer(value: unknown, origin: string): unknown {
  const fromOrigin = (item: unknown): item is string =>
    typeof item === 'string' &&
    item.length <= 2000 &&
    origin.startsWith('https://') &&
    item.startsWith(`${origin}/`);
  const bounded = (item: unknown, depth: number): unknown => {
    if (typeof item === 'string') return item.slice(0, 4000);
    if (typeof item === 'number') return Number.isFinite(item) ? item : null;
    if (typeof item === 'boolean' || item === null) return item;
    if (depth >= 6) return null;
    if (Array.isArray(item))
      return item.slice(0, 500).map((entry) => bounded(entry, depth + 1));
    if (isRecord(item)) {
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(item).slice(0, 80)) {
        if (key.length > 64) continue;
        if (/url|image|avatar/i.test(key)) {
          out[key] = fromOrigin(entry) ? entry : null;
          continue;
        }
        out[key] = bounded(entry, depth + 1);
      }
      return out;
    }
    return null;
  };
  return bounded(value, 0);
}

export function createClubFederationWorker(
  settings: FollowFederationSettings,
  options: {
    readonly database: FollowFederationDatabase;
    readonly remote?: JsonTransport;
    readonly log?: (message: string) => void;
  },
): ClubFederationWorker {
  const remote =
    options.remote ?? createGuardedTransport(settings.allowPrivate);
  const log = options.log ?? (() => undefined);
  const remoteApis = new Map<string, { base: string; at: number }>();
  const localRpc = (
    name: FederationFunction,
    parameters: Record<string, unknown>,
  ) => options.database.call(name, parameters);

  /** The other server's Saker API, from its discovery document, if it offers clubs. */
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
      !/^https?:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?\/api\/v1$/.test(base) ||
      !Array.isArray(body.capabilities) ||
      !body.capabilities.includes(clubFederationCapability)
    )
      throw new Error('discovery_refused');
    if (remoteApis.size > 2000) remoteApis.clear();
    remoteApis.set(origin, { base, at: Date.now() });
    return base;
  }

  const remoteRpc = async (
    origin: string,
    operation: ClubOperation,
    parameters: Record<string, unknown>,
  ): Promise<unknown> => {
    const base = await remoteApi(origin);
    const exchange = await remote(
      new URL(`${base}/club-federation/${operation}`),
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

  async function handleMembership(work: MembershipWork): Promise<boolean> {
    const report = (outcome: string, answer?: unknown) =>
      localRpc('club_worker_membership_result', {
        p_membership_id: work.membership_id,
        p_outcome: outcome,
        p_answer: answer ?? null,
      });
    try {
      if (work.status === 'requesting') {
        const answer = await remoteRpc(work.origin, 'request-join', {
          p_member: work.member,
          p_member_id: work.member_id,
          p_member_origin: settings.origin,
          p_display_name: work.display_name ?? '',
          p_club_id: work.club_id,
          p_invite_code: work.invite_code ?? '',
          p_share_activity: work.share_activity,
          p_token: work.token,
        });
        if (!isRecord(answer) || answer.ok !== true) throw new Error('refused');
        await report('delivered');
      } else if (work.status === 'leaving') {
        // Its own outcomes, so a sync still under way when the member left can't be taken
        // for the leave.
        try {
          await remoteRpc(work.origin, 'leave', { p_token: work.token });
        } catch (error) {
          const reason = error instanceof Error ? error.message : 'error';
          await report('leave_failed', { error: reason.slice(0, 100) }).catch(
            () => undefined,
          );
          return false;
        }
        await report('left');
      } else {
        const answer = await remoteRpc(work.origin, 'sync', {
          p_token: work.token,
          p_display_name: work.display_name ?? '',
          p_totals: isRecord(work.totals) ? work.totals : {},
        });
        if (!isRecord(answer) || typeof answer.status !== 'string')
          throw new Error('bad_answer');
        await report('synced', boundClubAnswer(answer, work.origin));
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

  async function handleUnverified(work: ClubUnverifiedWork): Promise<boolean> {
    let confirmed = false;
    let reached = true;
    try {
      confirmed =
        (await remoteRpc(work.origin, 'confirm', {
          p_member: work.member,
          p_member_id: work.member_id,
          p_club_id: work.club_id,
          p_club_origin: settings.origin,
          p_token: work.token,
        })) === true;
    } catch {
      // A server that just asked can be reached; one that cannot is refused, so made-up
      // requests never pile up. A real person can simply join again.
      reached = false;
    }
    await localRpc('club_worker_verified', {
      p_token: work.token,
      p_confirmed: confirmed,
    });
    return reached;
  }

  async function handleDeparture(work: DepartureWork): Promise<boolean> {
    let outcome: 'delivered' | 'failed';
    try {
      await remoteRpc(work.origin, 'leave', { p_token: work.token });
      outcome = 'delivered';
    } catch {
      outcome = 'failed';
    }
    await localRpc('club_worker_departure_result', {
      p_token: work.token,
      p_outcome: outcome,
    });
    return outcome === 'delivered';
  }

  const refuse = async (request: ClubUnverifiedWork): Promise<void> => {
    await localRpc('club_worker_verified', {
      p_token: request.token,
      p_confirmed: false,
    });
  };

  let running = false;
  let timer: NodeJS.Timeout | undefined;
  const resting = new Map<string, number>();
  const isResting = (origin: string): boolean => {
    const until = resting.get(origin);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    resting.delete(origin);
    return false;
  };
  const rest = (origin: string): void => {
    if (resting.size > 5000) resting.clear();
    resting.set(origin, Date.now() + restAfterFailureMilliseconds);
  };

  interface Work {
    readonly origin: string;
  }

  /** One kind of work: several servers at once, one request at a time to each. */
  async function stage(
    name: FederationFunction,
    handle: (work: Work) => Promise<boolean>,
    whileResting?: (work: Work) => Promise<void>,
  ): Promise<void> {
    const startedAt = Date.now();
    let list: unknown;
    try {
      list = await localRpc(name, { p_limit: 40 });
    } catch {
      log(`Club federation ${name} failed: database error`);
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
        'club_worker_unverified',
        (work) => handleUnverified(work as ClubUnverifiedWork),
        (work) => refuse(work as ClubUnverifiedWork),
      );
      await stage('club_worker_departures', (work) =>
        handleDeparture(work as DepartureWork),
      );
      await stage('club_worker_memberships', (work) =>
        handleMembership(work as MembershipWork),
      );
    } finally {
      running = false;
    }
  }

  let checking = 0;
  return {
    runOnce,
    async ask(origin, operation, parameters) {
      if (isResting(origin)) return undefined;
      try {
        return await remoteRpc(origin, operation, parameters);
      } catch (error) {
        // Only a server that cannot be reached rests; a refusal (status_4xx) does not.
        if (!(error instanceof Error && error.message.startsWith('status_4')))
          rest(origin);
        return undefined;
      }
    },
    checkNow(request) {
      if (isResting(request.origin)) {
        void refuse(request).catch(() => undefined);
        return;
      }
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
