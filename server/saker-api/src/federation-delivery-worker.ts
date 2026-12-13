import { createHash, createPublicKey, type KeyObject } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import {
  isFederationContentReceipt,
  maximumRelationshipActivityBytes,
  parseFederationActivity,
  type ParsedFederationActivity,
} from './federation-activities.js';
import {
  FEDERATION_MAX_BODY_BYTES,
  signFederationRequest,
} from './federation-http-signatures.js';
import { rejectDuplicateKeys } from './publication-review.js';

export type FederationDeliveryOutcome =
  | 'delivered'
  | 'cancelled_before_send'
  | 'failed_before_send'
  | 'uncertain_prior_delivery';
export interface FederationDeliveryJob {
  readonly workerId: string;
  readonly jobId: string;
  readonly leaseId: string;
  readonly leaseExpiresAt: number;
  readonly actorUri: string;
  readonly recipientActor: string;
  readonly inbox: string;
  readonly activityId: string;
  readonly body: Uint8Array;
  readonly bodySha256: string;
  readonly keyId: string;
  readonly keyEpoch: number;
  readonly keySha256: string;
  readonly peerKeyEpoch: number;
}
export interface FederationDispatchPermit {
  readonly cancelRequested: boolean;
  readonly terminalOutcome: FederationDeliveryOutcome | null;
  readonly workerId: string;
  readonly jobId: string;
  readonly leaseId: string;
  readonly permitId: string;
  readonly bodySha256: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly keyEpoch: number;
  readonly peerKeyEpoch: number;
}
export interface FederationDispatchCancellation {
  readonly workerId: string;
  readonly jobId: string;
  readonly leaseId: string;
  readonly permitId: string | null;
  readonly revocationId: string;
}
export interface FederationRelationshipPeerReceipt {
  readonly federation_version: 1;
  readonly actor_id: string;
  readonly activity_id: string;
  readonly body_sha256: string;
  readonly follow_id: string;
  readonly state: 'pending' | 'accepted' | 'rejected' | 'revoked';
  readonly revision: number;
  readonly effect: 'request' | 'accept' | 'reject' | 'revoke' | 'none';
}
/** §2.3 recipient receipt for publication and interaction activities. */
export interface FederationContentPeerReceipt {
  readonly federation_version: 1;
  readonly actor_id: string;
  readonly activity_id: string;
  readonly body_sha256: string;
  readonly kind: 'content';
  readonly effect:
    | 'created'
    | 'updated'
    | 'deleted'
    | 'liked'
    | 'unliked'
    | 'commented'
    | 'comment_deleted'
    | 'flagged'
    | 'actor_deleted'
    | 'none';
}
export type FederationPeerReceipt =
  FederationRelationshipPeerReceipt | FederationContentPeerReceipt;
/** Activities and receipts share the synthetic peer body bound. */
const maximumDeliveryBodyBytes = FEDERATION_MAX_BODY_BYTES;
/** Current (`#main-key`) or rotated (`#key-<n>`) key of the sending actor. */
function signingKeyId(actorUri: string, keyId: string): boolean {
  return (
    keyId === actorUri + '#main-key' ||
    (keyId.startsWith(actorUri + '#key-') &&
      /^[1-9][0-9]{0,5}$/.test(keyId.slice((actorUri + '#key-').length)))
  );
}
/** Every call must have its own bounded I/O and join its work before settling.
 * No Promise.race timeout may leave a permit or transport task unjoined. Exact
 * lease/permit fencing, retry budgets and persistence belong to this store. */
export interface FederationDeliveryWorkerStore {
  claim(
    workerId: string,
    limit: number,
  ): Promise<readonly FederationDeliveryJob[]>;
  permit(
    workerId: string,
    jobId: string,
    leaseId: string,
    signal: AbortSignal,
  ): Promise<FederationDispatchPermit | undefined>;
  /** Definitive lookup after a lost/aborted permit reply. Undefined proves no
   * permit committed for this exact lease; unavailable lookup must reject. */
  resolvePermit(
    workerId: string,
    jobId: string,
    leaseId: string,
  ): Promise<FederationDispatchPermit | undefined>;
  cancellations(
    workerId: string,
    signal: AbortSignal,
  ): Promise<readonly FederationDispatchCancellation[]>;
  finish(
    workerId: string,
    jobId: string,
    leaseId: string,
    permitId: string | null,
    outcome: FederationDeliveryOutcome,
    peerReceipt: FederationPeerReceipt | null,
  ): Promise<void>;
}
export interface FederationWorkerSigningKey {
  readonly actorUri: string;
  readonly keyOwner: string;
  readonly keyId: string;
  readonly keyEpoch: number;
  readonly privateKey: KeyObject;
}
export interface FederationWorkerHttpResponse {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
}
export interface FederationWorkerSignedRequest {
  readonly target: string;
  readonly method: 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}
export interface PreparedFederationTransport {
  /** Fresh physical fixture attestation; must not transmit the activity body. */
  reattest(signal: AbortSignal): Promise<void>;
  send(
    request: FederationWorkerSignedRequest,
    signal: AbortSignal,
  ): Promise<FederationWorkerHttpResponse>;
  /** Join all operation resources for this attempt, including aborted I/O. */
  close(): Promise<void>;
}
export interface FederationDeliveryWorkerOptions {
  readonly workerId: string;
  /** The owned fixture pair, or empty for public HTTPS peers. */
  readonly origins: readonly string[];
  readonly store: FederationDeliveryWorkerStore;
  readonly resolveKey: (
    job: Readonly<Omit<FederationDeliveryJob, 'body'>>,
    signal: AbortSignal,
  ) => Promise<FederationWorkerSigningKey>;
  readonly prepareTransport: (
    target: string,
    signal: AbortSignal,
  ) => Promise<PreparedFederationTransport>;
  readonly nowSeconds: () => number;
  readonly nonce: () => string;
  readonly cancellationPollMilliseconds?: number;
}
export class FederationDeliveryWorkerError extends Error {
  constructor() {
    super('Federation delivery worker requires supervision');
    this.name = 'FederationDeliveryWorkerError';
  }
}
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const integer = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= 0;
function fail(): never {
  throw new FederationDeliveryWorkerError();
}
function leaseKey(value: { jobId: string; leaseId: string }): string {
  return `${value.jobId}/${value.leaseId}`;
}
function actor(value: string, origins: readonly string[]): boolean {
  if (origins.length === 0) {
    try {
      const uri = new URL(value);
      return (
        uri.protocol === 'https:' &&
        uri.port === '' &&
        uri.href === value &&
        uri.pathname.startsWith('/federation/actors/') &&
        uuid.test(uri.pathname.slice('/federation/actors/'.length))
      );
    } catch {
      return false;
    }
  }
  return origins.some(
    (origin) =>
      value.startsWith(`${origin}/federation/actors/`) &&
      uuid.test(value.slice(`${origin}/federation/actors/`.length)),
  );
}
function validateOrigins(origins: readonly string[]): void {
  if (origins.length === 0) return;
  if (origins.length !== 2 || new Set(origins).size !== 2) fail();
  for (const origin of origins) {
    const uri = new URL(origin);
    if (
      uri.origin !== origin ||
      uri.href !== origin + '/' ||
      uri.protocol !== 'http:' ||
      uri.hostname !== '127.0.0.1' ||
      Number(uri.port) < 57000 ||
      Number(uri.port) > 59999
    )
      fail();
  }
}
function receipt(
  response: FederationWorkerHttpResponse,
  job: FederationDeliveryJob,
  parsed: ParsedFederationActivity,
): FederationPeerReceipt {
  const types = response.headers.filter(
    ([name]) => name.toLowerCase() === 'content-type',
  );
  if (
    response.status !== 202 ||
    response.body.byteLength > maximumRelationshipActivityBytes ||
    types.length !== 1 ||
    types[0]?.[1].split(';')[0] !== 'application/json' ||
    response.headers.some(
      ([name]) => name.toLowerCase() === 'content-encoding',
    ) ||
    (response.body[0] === 239 &&
      response.body[1] === 187 &&
      response.body[2] === 191)
  )
    fail();
  const text = new TextDecoder('utf8', { fatal: true }).decode(response.body);
  rejectDuplicateKeys(text);
  const value = JSON.parse(text) as unknown;
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    fail();
  const result = value as Record<string, unknown>;
  if (parsed.kind !== 'relationship') {
    // Content receipts: exact recipient, activity, digest and an effect this
    // activity may truthfully cause; never a claim of remote erasure.
    if (
      !isFederationContentReceipt(
        result,
        parsed,
        job.recipientActor.slice(job.recipientActor.lastIndexOf('/') + 1),
      ) ||
      result.activity_id !== job.activityId ||
      result.body_sha256 !== job.bodySha256
    )
      fail();
    return Object.freeze(result) as unknown as FederationContentPeerReceipt;
  }
  const command = parsed.command;
  const keys = [
    'federation_version',
    'actor_id',
    'activity_id',
    'body_sha256',
    'follow_id',
    'state',
    'revision',
    'effect',
  ];
  const activity = command.activity;
  if (
    Object.keys(result).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(result, key)) ||
    result.federation_version !== 1 ||
    result.actor_id !==
      job.recipientActor.slice(job.recipientActor.lastIndexOf('/') + 1) ||
    result.activity_id !== job.activityId ||
    result.body_sha256 !== job.bodySha256 ||
    result.follow_id !==
      (activity.type === 'Follow' ? activity.id : activity.object.id) ||
    !['pending', 'accepted', 'rejected', 'revoked'].includes(
      String(result.state),
    ) ||
    typeof result.revision !== 'number' ||
    !integer(result.revision) ||
    result.revision < 1 ||
    !['request', 'accept', 'reject', 'revoke', 'none'].includes(
      String(result.effect),
    )
  )
    fail();
  return Object.freeze(result) as unknown as FederationPeerReceipt;
}
interface Generation {
  readonly controller: AbortController;
  cancelled: boolean;
}
interface Batch {
  readonly controller: AbortController;
  readonly generations: Map<string, Generation>;
  readonly cancelled: Set<string>;
  failed: boolean;
}

/** One host supervisor owns this worker until stop() has joined every task.
 * There is no distributed takeover, in-memory durable dedupe or automatic retry.
 * runBatch claims at most four; retries require a new durable claim and nonce.
 * A failed finish/permit lookup leaves durable work pending for the supervisor. */
export class FederationDeliveryWorker {
  readonly #options: FederationDeliveryWorkerOptions;
  #stopped = false;
  #running: Promise<void> | undefined;
  #batch: Batch | undefined;
  constructor(options: FederationDeliveryWorkerOptions) {
    validateOrigins(options.origins);
    if (
      !uuid.test(options.workerId) ||
      !integer(options.cancellationPollMilliseconds ?? 20) ||
      (options.cancellationPollMilliseconds ?? 20) < 1 ||
      (options.cancellationPollMilliseconds ?? 20) > 1000
    )
      fail();
    this.#options = {
      ...options,
      origins: Object.freeze([...options.origins]),
    };
  }
  runBatch(): Promise<void> {
    if (this.#stopped)
      return Promise.reject(new FederationDeliveryWorkerError());
    if (this.#running) return this.#running;
    const running = this.#run();
    this.#running = running;
    void running.then(
      () => {
        this.#running = undefined;
      },
      () => {
        this.#running = undefined;
      },
    );
    return running;
  }
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#batch) this.#cancelAll(this.#batch);
    await this.#running;
  }
  #cancelAll(batch: Batch): void {
    batch.controller.abort();
    for (const generation of batch.generations.values()) {
      generation.cancelled = true;
      generation.controller.abort();
    }
  }
  async #watch(batch: Batch): Promise<void> {
    const { store, workerId } = this.#options;
    try {
      while (!batch.controller.signal.aborted) {
        const cancellations = await store.cancellations(
          workerId,
          batch.controller.signal,
        );
        if (cancellations.length > 256) fail();
        for (const cancellation of cancellations) {
          if (
            cancellation.workerId !== workerId ||
            !uuid.test(cancellation.jobId) ||
            !uuid.test(cancellation.leaseId) ||
            !uuid.test(cancellation.revocationId) ||
            (cancellation.permitId !== null &&
              !uuid.test(cancellation.permitId))
          )
            fail();
          const key = leaseKey(cancellation);
          batch.cancelled.add(key);
          const generation = batch.generations.get(key);
          if (generation) {
            generation.cancelled = true;
            generation.controller.abort();
          }
        }
        if (batch.cancelled.size > 4096) fail();
        await pause(
          this.#options.cancellationPollMilliseconds ?? 20,
          undefined,
          { signal: batch.controller.signal },
        );
      }
    } catch {
      if (!batch.controller.signal.aborted) {
        batch.failed = true;
        this.#cancelAll(batch);
      }
    }
  }
  async #run(): Promise<void> {
    const batch: Batch = {
      controller: new AbortController(),
      generations: new Map(),
      cancelled: new Set(),
      failed: false,
    };
    this.#batch = batch;
    const watcher = this.#watch(batch); // Starts before claim/preparation/permit.
    let failed = false;
    const tasks: Promise<void>[] = [];
    try {
      const jobs = await this.#options.store.claim(this.#options.workerId, 4);
      if (jobs.length > 4) fail();
      for (const raw of jobs) {
        if (
          raw.workerId !== this.#options.workerId ||
          !uuid.test(raw.jobId) ||
          !uuid.test(raw.leaseId)
        )
          fail();
        const key = leaseKey(raw);
        if (batch.generations.has(key)) fail();
        const generation = {
          controller: new AbortController(),
          cancelled: false,
        };
        batch.generations.set(key, generation);
        if (this.#stopped || batch.failed || batch.cancelled.has(key)) {
          generation.cancelled = true;
          generation.controller.abort();
        }
        if (
          !(raw.body instanceof Uint8Array) ||
          raw.body.byteLength > maximumDeliveryBodyBytes
        )
          fail();
        const job = Object.freeze({ ...raw, body: Buffer.from(raw.body) });
        tasks.push(this.#attempt(job, generation));
      }
    } catch {
      failed = true;
      this.#cancelAll(batch);
    } finally {
      const results = await Promise.allSettled(tasks);
      if (results.some((result) => result.status === 'rejected')) failed = true;
      batch.controller.abort();
      await watcher;
      this.#batch = undefined;
    }
    if (failed || batch.failed) fail();
  }
  async #attempt(
    job: FederationDeliveryJob,
    generation: Generation,
  ): Promise<void> {
    const options = this.#options,
      { store, workerId } = options;
    let permit: FederationDispatchPermit | undefined,
      prepared: PreparedFederationTransport | undefined;
    let permitAttempted = false,
      transportInvoked = false,
      peerReceipt: FederationPeerReceipt | null = null;
    let outcome: FederationDeliveryOutcome;
    let closeFailed = false;
    const check = () => {
      const current = options.nowSeconds();
      if (
        this.#stopped ||
        generation.cancelled ||
        generation.controller.signal.aborted ||
        !integer(current) ||
        job.leaseExpiresAt <= current ||
        (permit !== undefined &&
          (permit.expiresAt <= current ||
            permit.cancelRequested ||
            permit.terminalOutcome !== null))
      )
        fail();
    };
    const validatePermit = (value: FederationDispatchPermit) => {
      if (typeof value.cancelRequested !== 'boolean') fail();
      if (value.cancelRequested || value.terminalOutcome !== null) {
        generation.cancelled = true;
        fail();
      }
      if (
        value.workerId !== workerId ||
        value.jobId !== job.jobId ||
        value.leaseId !== job.leaseId ||
        !uuid.test(value.permitId) ||
        value.bodySha256 !== job.bodySha256 ||
        value.keyEpoch !== job.keyEpoch ||
        value.peerKeyEpoch !== job.peerKeyEpoch ||
        !integer(value.issuedAt) ||
        !integer(value.expiresAt) ||
        value.issuedAt > options.nowSeconds() ||
        value.expiresAt <= options.nowSeconds() ||
        value.expiresAt > job.leaseExpiresAt
      )
        fail();
    };
    try {
      check();
      if (
        !integer(job.leaseExpiresAt) ||
        !actor(job.actorUri, options.origins) ||
        !actor(job.recipientActor, options.origins) ||
        new URL(job.actorUri).origin === new URL(job.recipientActor).origin ||
        job.inbox !== job.recipientActor + '/inbox' ||
        !signingKeyId(job.actorUri, job.keyId) ||
        !integer(job.keyEpoch) ||
        job.keyEpoch < 1 ||
        !integer(job.peerKeyEpoch) ||
        job.peerKeyEpoch < 1 ||
        !/^[a-f0-9]{64}$/.test(job.keySha256) ||
        !/^[a-f0-9]{64}$/.test(job.bodySha256) ||
        job.body.byteLength > maximumDeliveryBodyBytes ||
        createHash('sha256').update(job.body).digest('hex') !== job.bodySha256
      )
        fail();
      const parsed = parseFederationActivity(job.body, {
        verifiedActor: job.actorUri,
        recipientActor: job.recipientActor,
        localPeerOrigins: options.origins,
      });
      if (parsed.command.activity.id !== job.activityId) fail();
      const metadata = { ...job };
      Reflect.deleteProperty(metadata, 'body');
      const key = await options.resolveKey(
        Object.freeze(metadata),
        generation.controller.signal,
      );
      check();
      if (
        key.actorUri !== job.actorUri ||
        key.keyOwner !== job.actorUri ||
        key.keyId !== job.keyId ||
        key.keyEpoch !== job.keyEpoch ||
        key.privateKey.type !== 'private' ||
        key.privateKey.asymmetricKeyType !== 'ed25519' ||
        createHash('sha256')
          .update(
            createPublicKey(key.privateKey).export({
              type: 'spki',
              format: 'der',
            }),
          )
          .digest('hex') !== job.keySha256
      )
        fail();
      prepared = await options.prepareTransport(
        job.inbox,
        generation.controller.signal,
      );
      check();
      await prepared.reattest(generation.controller.signal);
      check();
      permitAttempted = true;
      permit = await store.permit(
        workerId,
        job.jobId,
        job.leaseId,
        generation.controller.signal,
      );
      if (permit === undefined) {
        generation.cancelled = true;
        fail();
      }
      validatePermit(permit);
      check();
      const created = options.nowSeconds();
      const request = {
        method: 'POST',
        targetUri: job.inbox,
        authority: new URL(job.inbox).host,
        headers: [['content-type', 'application/activity+json']] as const,
        rawBody: job.body,
      };
      const fields = signFederationRequest(
        request,
        {
          keyId: key.keyId,
          privateKey: key.privateKey,
          created,
          expires: Math.min(created + 300, permit.expiresAt),
          nonce: options.nonce(),
        },
        created,
        options.origins.length === 0 ? undefined : { origins: options.origins },
      );
      check();
      transportInvoked = true; // Invocation is the conservative disclosure boundary.
      const response = await prepared.send(
        {
          target: job.inbox,
          method: 'POST',
          body: Buffer.from(job.body),
          headers: Object.freeze(
            Object.fromEntries([...request.headers, ...fields]),
          ),
        },
        generation.controller.signal,
      );
      peerReceipt = receipt(response, job, parsed);
      outcome = 'delivered'; // Exact observed ACK is evidence even if cancellation follows.
    } catch {
      outcome = transportInvoked
        ? 'uncertain_prior_delivery'
        : generation.cancelled || this.#stopped
          ? 'cancelled_before_send'
          : 'failed_before_send';
    } finally {
      if (prepared) {
        try {
          await prepared.close();
        } catch {
          closeFailed = true;
        }
      }
    }
    if (closeFailed) fail();
    if (permitAttempted && permit === undefined) {
      // Never infer absent permit from an aborted/lost RPC response.
      permit = await store.resolvePermit(workerId, job.jobId, job.leaseId);
    }
    if (permit !== undefined) {
      // Recovery must preserve exact fencing even when already expired/cancelled.
      if (
        permit.workerId !== workerId ||
        permit.jobId !== job.jobId ||
        permit.leaseId !== job.leaseId ||
        permit.bodySha256 !== job.bodySha256 ||
        !uuid.test(permit.permitId)
      )
        fail();
    }
    // A terminal permit is historical authority, never a new no-send claim.
    if (permit !== undefined && permit.terminalOutcome !== null) fail();
    await store.finish(
      workerId,
      job.jobId,
      job.leaseId,
      permit?.permitId ?? null,
      outcome,
      peerReceipt,
    );
  }
}
