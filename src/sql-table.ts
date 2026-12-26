import { CleanUpSchedule } from "./clean-up-schedule.ts";
import type { Database } from "./database/database.ts";
import type { Sql } from "./database/query.ts";
import { log } from "./log.ts";

const CLEAN_UP_MS = 60_000;

/** The error of PostgreSQL when two processes make the same table at the same time. */
const ALREADY_THERE = new Set(["23505", "42P07"]);

/**
 * A table that makes itself, in SQLite or PostgreSQL, and whose rows expire. Each has a text `id`, and the
 * columns have to have an `expires_at` in milliseconds since 1970.
 */
export class SqlTable {
  /** Whether other processes see the same rows. */
  readonly isShared: boolean;
  readonly #database: Database;
  readonly #name: string;
  readonly #columns: string;
  readonly #cleanUps = new CleanUpSchedule(CLEAN_UP_MS, { waitsFirst: true });
  #creation: Promise<void> | undefined;

  constructor(database: Database, name: string, columns: string) {
    this.#database = database;
    this.isShared = database.isShared;
    this.#name = name;
    this.#columns = columns;
  }

  /** Runs a statement once the table is there. */
  async run(statement: (sql: Sql) => PromiseLike<any[]>): Promise<any[]> {
    await this.#createOnce();
    const rows = await statement(this.#database.sql);
    this.#cleanUp();
    return rows;
  }

  #createOnce(): Promise<void> {
    if (this.#creation) return this.#creation;
    const creation = this.#create();
    // In a transaction it may still be undone. And if this fails, the next call tries again.
    if (this.#database.isInTransaction) return creation;
    this.#creation = creation.catch((error) => {
      this.#creation = undefined;
      throw error;
    });
    return this.#creation;
  }

  async #create(): Promise<void> {
    await this.#make(`CREATE TABLE IF NOT EXISTS ${this.#name} (id TEXT PRIMARY KEY, ${this.#columns})`);
    // Also for a table that was made before it had one. Cleaning up looks for the rows by it.
    const index = `${this.#name}_expires_at`;
    if (!(await this.#hasIndex(index))) {
      await this.#make(`CREATE INDEX IF NOT EXISTS ${index} ON ${this.#name} (expires_at)`);
    }
  }

  /**
   * In PostgreSQL, `CREATE INDEX` locks out writes to the table until the transaction ends, even if the index is
   * there already. So this looks first.
   */
  async #hasIndex(index: string): Promise<boolean> {
    if (this.#database.adapter !== "postgres") return false;
    const [row] = await this.#database.sql`SELECT to_regclass(${index}) IS NOT NULL AS found`;
    return row.found;
  }

  async #make(statement: string): Promise<void> {
    try {
      // PostgreSQL fails if another process does this at the same time.
      await this.#database.transaction(() => this.#database.sql.unsafe(statement));
    } catch (error) {
      const { errno } = error as { errno?: string };
      if (!ALREADY_THERE.has(String(errno))) throw error;
    }
  }

  /** Deletes expired rows once in a while, while nobody waits for that. */
  #cleanUp(): void {
    const now = Date.now();
    // A transaction would be over before this is.
    if (this.#database.isInTransaction || !this.#cleanUps.takeIfDue(now)) return;
    this.#database.sql
      .unsafe(`DELETE FROM ${this.#name} WHERE expires_at <= ${now}`)
      .catch((error) => log.error(`old rows of ${this.#name} weren't deleted`, { error }));
  }
}
