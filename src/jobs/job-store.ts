import type { Database } from "../database/database.ts";
import type { Migration } from "../database/migrations.ts";
import type { Sql } from "../database/query.ts";

/** Something to do, as one process has it for now. */
export interface ClaimedJob {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  /** 1 for the first time. */
  readonly attempt: number;
  readonly addedAt: number;
}

/** A job that was tried as often as it may be. */
export interface FailedJob {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
  readonly attempts: number;
  readonly error: string;
  /** In milliseconds since 1970. */
  readonly failedAt: number;
}

export interface NewJob {
  readonly name: string;
  readonly input: unknown;
  readonly runAt: number;
  readonly key: string | undefined;
}

/**
 * A job waits until `run_at`. Whoever takes it moves that a bit into the future, and again for as long as it
 * runs. So a job whose process has died comes back by itself. `claim` tells who has it.
 */
const MIGRATIONS: readonly Migration[] = [
  {
    name: "moradon/jobs/1",
    text: `
      CREATE TABLE moradon_jobs (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, unique_key TEXT, input TEXT,
        added_at BIGINT NOT NULL, run_at BIGINT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, claim TEXT,
        failed_at BIGINT, error TEXT, UNIQUE (name, unique_key));
      CREATE INDEX moradon_jobs_due ON moradon_jobs (run_at) WHERE failed_at IS NULL;
      CREATE INDEX moradon_jobs_failed ON moradon_jobs (failed_at) WHERE failed_at IS NOT NULL;
      CREATE TABLE moradon_schedules (
        name TEXT PRIMARY KEY, schedule TEXT NOT NULL, next_at BIGINT NOT NULL);`,
  },
];

const parse = (json: string | null): unknown => (json === null ? undefined : JSON.parse(json));

/** Keeps jobs in SQLite or PostgreSQL. */
export class JobStore {
  readonly #database: Database;
  readonly #sql: Sql;

  constructor(database: Database) {
    database["~addMigrations"](MIGRATIONS);
    this.#database = database;
    this.#sql = database.sql;
  }

  /** Tells whether it was added, which it isn't if there is one with the same key. */
  async add({ name, input, runAt, key }: NewJob): Promise<boolean> {
    const row = {
      id: crypto.randomUUID(),
      name,
      unique_key: key ?? null,
      input: JSON.stringify(input) ?? null,
      added_at: Date.now(),
      run_at: runAt,
    };
    const { count } = await this.#sql`
      INSERT INTO moradon_jobs ${this.#sql(row)} ON CONFLICT (name, unique_key) DO NOTHING`;
    return count > 0;
  }

  /** Takes some of the jobs that are due, which nobody else gets until `until`. */
  async claim(names: readonly string[], count: number, claim: string, until: number): Promise<ClaimedJob[]> {
    const sql = this.#sql;
    const due = sql`
      SELECT id FROM moradon_jobs
      WHERE failed_at IS NULL AND run_at <= ${Date.now()} AND name IN ${sql([...names])}
      ORDER BY run_at LIMIT ${count}`;
    const isPostgres = this.#database.adapter === "postgres";
    if (!isPostgres) {
      // Looking first spares the others the wait for a write that would change nothing.
      const [any] = await due;
      if (!any) return [];
    }
    const rows = await sql`
      WITH due AS MATERIALIZED (${due} ${isPostgres ? sql`FOR UPDATE SKIP LOCKED` : sql``})
      UPDATE moradon_jobs SET claim = ${claim}, run_at = ${until}, attempts = attempts + 1
      WHERE id IN (SELECT id FROM due) RETURNING *`;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      input: parse(row.input),
      attempt: Number(row.attempts),
      addedAt: Number(row.added_at),
    }));
  }

  /** Keeps jobs for longer, and gives those that this still has. */
  async extend(ids: readonly string[], claim: string, until: number): Promise<Set<string>> {
    const rows = await this.#sql<{ id: string }>`
      UPDATE moradon_jobs SET run_at = ${until} WHERE claim = ${claim} AND id IN ${this.#sql([...ids])} RETURNING id`;
    return new Set(rows.map(({ id }) => id));
  }

  // Those that follow do nothing if someone else has the job by now.

  async complete(id: string, claim: string): Promise<void> {
    await this.#sql`DELETE FROM moradon_jobs WHERE id = ${id} AND claim = ${claim}`;
  }

  async retryAt(id: string, claim: string, runAt: number, error: string): Promise<void> {
    await this.#sql`
      UPDATE moradon_jobs SET claim = NULL, run_at = ${runAt}, error = ${error}
      WHERE id = ${id} AND claim = ${claim}`;
  }

  /** Gives a job back as if it had never been taken. */
  async release(id: string, claim: string): Promise<void> {
    await this.#sql`
      UPDATE moradon_jobs SET claim = NULL, run_at = ${Date.now()}, attempts = attempts - 1
      WHERE id = ${id} AND claim = ${claim}`;
  }

  async fail(id: string, claim: string, error: string): Promise<void> {
    await this.#sql`
      UPDATE moradon_jobs SET claim = NULL, unique_key = NULL, failed_at = ${Date.now()}, error = ${error}
      WHERE id = ${id} AND claim = ${claim}`;
  }

  async failed(limit: number): Promise<FailedJob[]> {
    const rows = await this.#sql`
      SELECT * FROM moradon_jobs WHERE failed_at IS NOT NULL ORDER BY failed_at DESC, id LIMIT ${limit}`;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      input: parse(row.input),
      attempts: Number(row.attempts),
      error: row.error,
      failedAt: Number(row.failed_at),
    }));
  }

  async retryFailed(id: string): Promise<boolean> {
    const { count } = await this.#sql`
      UPDATE moradon_jobs SET failed_at = NULL, attempts = 0, run_at = ${Date.now()}
      WHERE id = ${id} AND failed_at IS NOT NULL`;
    return count > 0;
  }

  async deleteFailedBefore(time: number): Promise<void> {
    await this.#sql`DELETE FROM moradon_jobs WHERE failed_at < ${time}`;
  }

  /** Notes a schedule, whose next time stays as it is unless the schedule has changed. */
  async setSchedule(name: string, schedule: string, nextAt: number): Promise<void> {
    await this.#sql`
      INSERT INTO moradon_schedules ${this.#sql({ name, schedule, next_at: nextAt })}
      ON CONFLICT (name) DO UPDATE SET schedule = excluded.schedule, next_at = excluded.next_at
      WHERE moradon_schedules.schedule <> excluded.schedule`;
  }

  /** Adds the jobs of those schedules for which it is time. */
  async addScheduled(
    names: readonly string[],
    nextAfter: (name: string, now: number) => number,
  ): Promise<void> {
    if (names.length === 0) return;
    const now = Date.now();
    const rows = await this.#sql<{ name: string; next_at: unknown }>`
      SELECT name, next_at FROM moradon_schedules WHERE next_at <= ${now} AND name IN ${this.#sql([...names])}`;
    for (const { name, next_at } of rows) await this.#addOnce(name, next_at, now, nextAfter(name, now));
  }

  /** Of all processes that try, one adds the job. */
  async #addOnce(name: string, dueAt: unknown, now: number, nextAt: number): Promise<void> {
    await this.#database.transaction(async () => {
      const { count } = await this.#sql`
        UPDATE moradon_schedules SET next_at = ${nextAt} WHERE name = ${name} AND next_at = ${dueAt}`;
      // If the last one still waits or runs, this one is left out.
      if (count > 0) await this.add({ name, input: undefined, runAt: now, key: "schedule" });
    });
  }
}
