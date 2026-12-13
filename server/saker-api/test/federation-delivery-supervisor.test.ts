import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FederationDeliverySupervisor,
  type FederationSupervisorStore,
} from '../src/federation-delivery-supervisor.js';

function harness(overrides: Partial<FederationSupervisorStore> = {}) {
  const log: string[] = [];
  let id = 0;
  const store = {
    recover(workerId: string) {
      log.push(`recover:${workerId}`);
      return Promise.resolve();
    },
    retryable() {
      log.push('retryable');
      return Promise.resolve([]);
    },
    retry(workerId: string, jobId: string, lastPermit: string | null) {
      log.push(`retry:${workerId}:${jobId}:${String(lastPermit)}`);
      return Promise.resolve();
    },
    repairErasures() {
      log.push('repair');
      return Promise.resolve();
    },
    ...overrides,
  } as unknown as FederationSupervisorStore;
  const supervisor = new FederationDeliverySupervisor({
    store,
    newWorkerId: () => `worker-${String(++id)}`,
    newWorker: (workerId) => ({
      runBatch() {
        log.push(`batch:${workerId}`);
        return Promise.resolve();
      },
      stop() {
        log.push(`stop:${workerId}`);
        return Promise.resolve();
      },
    }),
    idleMilliseconds: 1,
    failureMilliseconds: 1,
  });
  return { supervisor, log };
}

void test('a cycle recovers before it retries, repairs or claims', async () => {
  const { supervisor, log } = harness();
  await supervisor.cycle();
  assert.deepEqual(log, [
    'recover:worker-1',
    'retryable',
    'repair',
    'batch:worker-1',
    'stop:worker-1',
  ]);
});

void test('a new process recovers under its own id and retries the dead worker', async () => {
  const { supervisor, log } = harness({
    retryable: () =>
      Promise.resolve([
        { jobId: 'job', lastPermit: 'permit', workerId: 'dead-worker' },
      ]),
  });
  await supervisor.cycle();
  assert.equal(log[0], 'recover:worker-1');
  assert.ok(log.includes('retry:dead-worker:job:permit'));
  assert.ok(
    log.indexOf('retry:dead-worker:job:permit') < log.indexOf('batch:worker-1'),
  );
});

void test('a failed recovery claims nothing', async () => {
  const { supervisor, log } = harness({
    recover: () => Promise.reject(new Error('database')),
  });
  await assert.rejects(supervisor.cycle());
  assert.deepEqual(log, []);
});

void test('a failed batch still stops its worker', async () => {
  const log: string[] = [];
  const supervisor = new FederationDeliverySupervisor({
    store: {
      recover: () => Promise.resolve(),
      retryable: () => Promise.resolve([]),
      repairErasures: () => Promise.resolve(),
    } as unknown as FederationSupervisorStore,
    newWorkerId: () => 'worker',
    newWorker: () => ({
      runBatch: () => Promise.reject(new Error('batch')),
      stop() {
        log.push('stop');
        return Promise.resolve();
      },
    }),
  });
  await assert.rejects(supervisor.cycle());
  assert.deepEqual(log, ['stop']);
});

void test('the loop survives a failed cycle and stop joins it', async () => {
  let cycles = 0;
  const failures: string[] = [];
  let stopped!: () => void;
  const reachedTwo = new Promise<void>((resolve) => {
    stopped = resolve;
  });
  const supervisor = new FederationDeliverySupervisor({
    store: {
      recover() {
        cycles++;
        if (cycles >= 2) stopped();
        return cycles === 1
          ? Promise.reject(new Error('down'))
          : Promise.resolve();
      },
      retryable: () => Promise.resolve([]),
      repairErasures: () => Promise.resolve(),
    } as unknown as FederationSupervisorStore,
    newWorkerId: () => 'worker',
    newWorker: () => ({
      runBatch: () => Promise.resolve(),
      stop: () => Promise.resolve(),
    }),
    idleMilliseconds: 1,
    failureMilliseconds: 1,
    onFailure: (stage) => failures.push(stage),
  });
  supervisor.start();
  await reachedTwo;
  await supervisor.stop();
  assert.ok(cycles >= 2);
  assert.deepEqual(failures, ['cycle']);
});
