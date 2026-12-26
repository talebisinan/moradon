import { clusterLink } from "../cluster/link.ts";
import type { Context } from "../context.ts";
import { HttpError } from "../errors.ts";
import { then } from "../maybe-promise.ts";
import type { Middleware } from "../middleware.ts";
import { networkOf } from "../network.ts";
import { type Hits, MemoryRateLimits, type RateLimitStore } from "../rate-limit-store.ts";

export interface RateLimitOptions {
  /** Tells this limit from the app's others, such as `login`. Limits with the same name count together. */
  readonly name: string;
  /** How many requests each client may send in a window. */
  readonly limit: number;
  readonly windowSeconds: number;
  /**
   * Tells clients apart, by their address by default. Behind a proxy, `serve` needs to know with `proxies`.
   * Requests for which this gives nothing aren't limited, such as those over shared memory.
   */
  readonly key?: (c: Context) => string | undefined;
  /** Where to count. By default all processes of one `serve` count together. */
  readonly store?: RateLimitStore;
}

const clientOf = ({ req }: Context) => (req.ip === undefined ? undefined : networkOf(req.ip));

const localLimits = new MemoryRateLimits();

/** Counts for all processes of one `serve` together. */
export const defaultRateLimits = (): RateLimitStore => clusterLink() ?? localLimits;

/** Refuses a client that has done something more often than a limit allows. */
export function checkLimit({ count, endsAt }: Hits, limit: number): void {
  if (count <= limit) return;
  const seconds = String(Math.max(1, Math.ceil((endsAt - Date.now()) / 1000)));
  throw new HttpError(429, "too many requests", { headers: { "retry-after": seconds } });
}

/** Refuses clients that send too much. */
export function rateLimit(options: RateLimitOptions): Middleware {
  const { name, limit, windowSeconds, key = clientOf, store } = options;
  return (c, next) => {
    const client = key(c);
    if (client === undefined) return next();
    const counter = store ?? defaultRateLimits();
    return then(counter.hit(name, client, windowSeconds * 1000), (hits) => {
      checkLimit(hits, limit);
      return next();
    });
  };
}
