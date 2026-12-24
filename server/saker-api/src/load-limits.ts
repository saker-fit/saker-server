// Limits that keep one caller from using up what everyone shares: memory for large request
// bodies, provider budgets, and lookups for callers that can make up a new id for each request.
import { createHash } from 'node:crypto';
import { ApiError } from './errors.js';

/** Sliding one-hour window: never more than `limit` calls in any 60 minutes. */
export class HourlyBudget {
  readonly #calls: number[] = [];
  public constructor(
    private readonly limit: number,
    private readonly now: () => number,
  ) {}
  public tryTake(): boolean {
    const cutoff = this.now() - 3_600_000;
    let first = this.#calls[0];
    while (first !== undefined && first <= cutoff) {
      this.#calls.shift();
      first = this.#calls[0];
    }
    if (this.#calls.length >= this.limit) return false;
    this.#calls.push(this.now());
    return true;
  }
  public retryAfterSeconds(): number {
    const oldest = this.#calls[0];
    if (oldest === undefined) return 1;
    return Math.max(1, Math.ceil((oldest + 3_600_000 - this.now()) / 1000));
  }
}

/** An hourly budget per account, so that one account cannot spend a shared one alone. */
export class HourlyShare {
  readonly #accounts = new Map<string, HourlyBudget>();
  public constructor(
    private readonly limit: number,
    private readonly now: () => number,
    private readonly maximumAccounts = 5000,
  ) {}
  public tryTake(account: string): boolean {
    const budget =
      this.#accounts.get(account) ?? new HourlyBudget(this.limit, this.now);
    // Most recently used last; the least recently used account is forgotten first.
    this.#accounts.delete(account);
    this.#accounts.set(account, budget);
    if (this.#accounts.size > this.maximumAccounts) {
      const oldest = this.#accounts.keys().next().value;
      if (oldest !== undefined) this.#accounts.delete(oldest);
    }
    return budget.tryTake();
  }
}

/**
 * Bounds the work done for ids the server has not seen work before. A caller can make up a new
 * id for every request, so a limit per id does not hold them; ids that worked are never held.
 */
export class UnknownCallerLimit {
  readonly #known = new Set<string>();
  readonly #budget: HourlyBudget;
  public constructor(
    hourlyLimit: number,
    now: () => number = () => Date.now(),
    private readonly maximumKnown = 20_000,
  ) {
    this.#budget = new HourlyBudget(hourlyLimit, now);
  }
  /** Throws 429 when the id is unknown and too many unknown ids were tried this hour. */
  public check(id: string): void {
    if (this.#known.has(UnknownCallerLimit.#hash(id)) || this.#budget.tryTake())
      return;
    throw new ApiError(
      429,
      'rate_limited',
      'retryable_transport',
      'Too many requests. Try again later.',
      { retryAfterSeconds: this.#budget.retryAfterSeconds() },
    );
  }
  /** The id belongs to someone. */
  public learn(id: string): void {
    if (this.#known.size >= this.maximumKnown) {
      const oldest = this.#known.values().next().value;
      if (oldest !== undefined) this.#known.delete(oldest);
    }
    this.#known.add(UnknownCallerLimit.#hash(id));
  }
  static #hash(id: string): string {
    return createHash('sha256').update(id).digest('base64');
  }
}

/** Lets a bounded number and size of requests through at once, in arrival order. */
export class ByteGate {
  private active = 0;
  private bytes = 0;
  private readonly waiting: { size: number; start: () => void }[] = [];

  public constructor(
    private readonly maximumActive: number,
    private readonly maximumBytes: number,
    private readonly waitMilliseconds: number,
    private readonly maximumWaiting: number,
  ) {}

  /** Resolves to a release function, or null when the caller should try again later. */
  public enter(declaredBytes: number): Promise<(() => void) | null> {
    const size = Math.min(Math.max(declaredBytes, 0), this.maximumBytes);
    if (this.waiting.length === 0 && this.fits(size))
      return Promise.resolve(this.admit(size));
    if (this.waiting.length >= this.maximumWaiting)
      return Promise.resolve(null);
    return new Promise((resolve) => {
      const entry = {
        size,
        start: () => {
          clearTimeout(timer);
          resolve(this.admit(size));
        },
      };
      const timer = setTimeout(() => {
        const index = this.waiting.indexOf(entry);
        if (index !== -1) this.waiting.splice(index, 1);
        resolve(null);
        // A large request that gave up may have been holding back smaller ones.
        this.startWaiting();
      }, this.waitMilliseconds);
      this.waiting.push(entry);
    });
  }

  private fits(size: number): boolean {
    return (
      this.active < this.maximumActive && this.bytes + size <= this.maximumBytes
    );
  }

  private admit(size: number): () => void {
    this.active++;
    this.bytes += size;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      this.bytes -= size;
      this.startWaiting();
    };
  }

  private startWaiting(): void {
    for (;;) {
      const next = this.waiting[0];
      if (next === undefined || !this.fits(next.size)) return;
      this.waiting.shift();
      next.start();
    }
  }
}
