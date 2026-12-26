import { CleanUpSchedule } from "./clean-up-schedule.ts";
import type { Database } from "./database/database.ts";
import type { MaybePromise } from "./maybe-promise.ts";
import { SqlTable } from "./sql-table.ts";

export interface Hits {
  /** How many requests there were in this window, with this one. */
  readonly count: number;
  /** When the window ends, in milliseconds since 1970. */
  readonly endsAt: number;
}

/** Counts requests. */
export interface RateLimitStore {
  /** Whether all processes that serve the app count together. */
  readonly isShared: boolean;
  /** Counts a request, in a window that starts with the first one. */
  hit(name: string, key: string, windowMs: number): MaybePromise<Hits>;
}

const CLEAN_UP_MS = 10_000;

/** Counts in this process. The supervisor of several processes uses it for all of them. */
export class MemoryRateLimits implements RateLimitStore {
  readonly isShared = false;
  readonly #windows = new Map<string, { count: number; endsAt: number }>();
  readonly #cleanUps = new CleanUpSchedule(CLEAN_UP_MS);

  hit(name: string, key: string, windowMs: number): Hits {
    const now = Date.now();
    if (this.#cleanUps.takeIfDue(now)) this.#cleanUp(now);
    const id = JSON.stringify([name, key]);
    let window = this.#windows.get(id);
    if (!window || window.endsAt <= now) {
      window = { count: 0, endsAt: now + windowMs };
      this.#windows.set(id, window);
    }
    window.count++;
    return { ...window };
  }

  #cleanUp(now: number): void {
    for (const [id, { endsAt }] of this.#windows) if (endsAt <= now) this.#windows.delete(id);
  }
}

/** Counts in SQLite or PostgreSQL, in a table `moradon_rate_limits`. This is for servers on several machines. */
export class SqlRateLimits implements RateLimitStore {
  readonly isShared: boolean;
  readonly #table: SqlTable;

  constructor(database: Database) {
    this.#table = new SqlTable(
      database,
      "moradon_rate_limits",
      "count BIGINT NOT NULL, expires_at BIGINT NOT NULL",
    );
    this.isShared = this.#table.isShared;
  }

  async hit(name: string, key: string, windowMs: number): Promise<Hits> {
    const id = JSON.stringify([name, key]);
    const now = Date.now();
    const endsAt = now + windowMs;
    // One statement, so that no two requests get the same count.
    const [row] = await this.#table.run(
      (sql) => sql`
        INSERT INTO moradon_rate_limits (id, count, expires_at) VALUES (${id}, 1, ${endsAt})
        ON CONFLICT (id) DO UPDATE SET
          count = CASE WHEN moradon_rate_limits.expires_at <= ${now} THEN 1 ELSE moradon_rate_limits.count + 1 END,
          expires_at = CASE
            WHEN moradon_rate_limits.expires_at <= ${now} THEN excluded.expires_at
            ELSE moradon_rate_limits.expires_at
          END
        RETURNING count, expires_at`,
    );
    return { count: Number(row.count), endsAt: Number(row.expires_at) };
  }
}
