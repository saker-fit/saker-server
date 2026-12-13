import { setTimeout as pause } from 'node:timers/promises';
import type { FederationDeliveryWorkerStore } from './federation-delivery-worker.js';

export interface FederationRetryableJob {
  readonly jobId: string;
  readonly lastPermit: string | null;
  /** Worker of the job's last lease. `retry` requires it, and recovery means
   * that worker has already exited. */
  readonly workerId: string;
}
export interface FederationSupervisorStore extends FederationDeliveryWorkerStore {
  /** Settles every lease held by any other worker from durable evidence. */
  recover(workerId: string): Promise<unknown>;
  retryable(limit: number): Promise<readonly FederationRetryableJob[]>;
  retry(
    workerId: string,
    jobId: string,
    lastPermit: string | null,
  ): Promise<void>;
  repairErasures(limit: number): Promise<unknown>;
}
export interface FederationSupervisedWorker {
  runBatch(): Promise<void>;
  stop(): Promise<void>;
}
export interface FederationDeliverySupervisorOptions {
  readonly store: FederationSupervisorStore;
  readonly newWorkerId: () => string;
  readonly newWorker: (workerId: string) => FederationSupervisedWorker;
  readonly idleMilliseconds?: number;
  readonly failureMilliseconds?: number;
  /** Names a stage only, never a cause: causes can carry peer or SQL text. */
  readonly onFailure?: (stage: 'cycle') => void;
}

/** The one delivery supervisor on a host. Only one may run per database: it
 * attests that every earlier worker has exited, which a second live supervisor
 * would make false. That mistake stays safe, because a settled lease can no longer
 * send and its receiver dedupes the retried bytes, but it wastes attempts.
 *
 * Every cycle starts from recovery under a new worker id, so a crash needs no
 * special path: the next process does what the next cycle does. A worker's joined
 * batch may leave a lease unsettled when finish failed; the same recovery settles
 * it. Nothing here retries in memory or holds durable state. */
export class FederationDeliverySupervisor {
  readonly #options: FederationDeliverySupervisorOptions;
  readonly #controller = new AbortController();
  #running: Promise<void> | undefined;
  #current: FederationSupervisedWorker | undefined;
  constructor(options: FederationDeliverySupervisorOptions) {
    this.#options = options;
  }
  /** One full cycle. Exposed so a harness can drive it without timers. */
  async cycle(): Promise<void> {
    const { store, newWorkerId, newWorker } = this.#options;
    const workerId = newWorkerId();
    await store.recover(workerId);
    for (const job of await store.retryable(16)) {
      await store.retry(job.workerId, job.jobId, job.lastPermit);
    }
    await store.repairErasures(16);
    if (this.#controller.signal.aborted) return;
    const worker = newWorker(workerId);
    this.#current = worker;
    try {
      await worker.runBatch();
    } finally {
      this.#current = undefined;
      await worker.stop();
    }
  }
  start(): void {
    if (this.#running !== undefined) throw new Error('supervisor_running');
    this.#running = this.#loop();
  }
  async #loop(): Promise<void> {
    const { signal } = this.#controller;
    while (!signal.aborted) {
      let failed = false;
      try {
        await this.cycle();
      } catch {
        failed = true;
        this.#options.onFailure?.('cycle');
      }
      try {
        await pause(
          failed
            ? (this.#options.failureMilliseconds ?? 10_000)
            : (this.#options.idleMilliseconds ?? 2_000),
          undefined,
          { signal },
        );
      } catch {
        return;
      }
    }
  }
  /** Joins the current worker. A later start must be a new instance. */
  async stop(): Promise<void> {
    this.#controller.abort();
    await this.#current?.stop();
    await this.#running;
  }
}
