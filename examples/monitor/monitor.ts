/** Checks sites and says when one goes down or comes back. Nothing here knows about requests or SQL. */
export interface Check {
  readonly url: string;
  readonly checkedAt: string;
  readonly isUp: boolean;
  readonly milliseconds: number;
}

export interface CheckRepository {
  add(check: Check): Promise<void>;
  /** The last checks of a site, the newest first. */
  latest(url: string, count: number): Promise<Check[]>;
}

export interface MonitorOptions {
  readonly sites: readonly string[];
  readonly checks: CheckRepository;
  readonly onCheck: (check: Check) => unknown;
  /** Runs when a site goes down or comes back. */
  readonly onChange: (check: Check) => Promise<unknown>;
  /** Tests use one that needs no network. */
  readonly fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
}

const TIMEOUT_MS = 10_000;

export class Monitor {
  readonly sites: readonly string[];
  readonly #options: MonitorOptions;

  constructor(options: MonitorOptions) {
    this.sites = options.sites;
    this.#options = options;
  }

  async checkAll(signal: AbortSignal): Promise<void> {
    await Promise.all(this.sites.map((url) => this.#check(url, signal)));
  }

  history(url: string, count = 100): Promise<Check[]> {
    return this.#options.checks.latest(url, count);
  }

  async #check(url: string, signal: AbortSignal): Promise<void> {
    const { checks, onCheck, onChange } = this.#options;
    const [before] = await checks.latest(url, 1);
    const start = performance.now();
    const isUp = await this.#answers(url, signal);
    const check = {
      url,
      checkedAt: new Date().toISOString(),
      isUp,
      milliseconds: Math.round(performance.now() - start),
    };
    await checks.add(check);
    onCheck(check);
    // A site counts as up before its first check, so only a failure is news then.
    if (isUp !== (before?.isUp ?? true)) await onChange(check);
  }

  async #answers(url: string, signal: AbortSignal): Promise<boolean> {
    const { fetch = globalThis.fetch } = this.#options;
    try {
      const reply = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
      await reply.body?.cancel();
      return reply.ok;
    } catch {
      signal.throwIfAborted(); // the app is stopping, which says nothing about the site
      return false;
    }
  }
}
