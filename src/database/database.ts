import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { SQL } from "bun";
import { clusterLink } from "../cluster/link.ts";
import { log } from "../log.ts";
import type { Resource } from "../resource.ts";
import { type Migration, migrate, readMigrations } from "./migrations.ts";
import { createSql, type Sql } from "./query.ts";
import { PostgresScope, type Scope, SqliteScope } from "./scope.ts";
import { SqliteConnection } from "./sqlite.ts";

export interface DatabaseOptions {
  /**
   * A folder with files such as `001_users.sql`, such as `new URL("./migrations/", import.meta.url)`. Those that
   * haven't run yet do so before the first statement, in the order of their numbers.
   */
  readonly migrations?: URL | string;
  /** How many connections to PostgreSQL each process may have, 10 by default. */
  readonly maxConnections?: number;
}

interface Transaction {
  readonly scope: Scope;
  /** Who wants to know that it is kept. */
  readonly listeners: (() => void)[];
}

/** The transaction is kept whatever this does, so its errors aren't those of the transaction. */
function notify(listener: () => void): void {
  try {
    listener();
  } catch (error) {
    log.error("something failed after a transaction", { error });
  }
}

const URLS = /^(?:(sqlite):(?:\/\/)?([^?]*)|postgres(?:ql)?:\/\/)/;
const IN_MEMORY = /^$|:memory:/;

/** The key of the lock in PostgreSQL that lets one process migrate at a time. Any fixed number will do. */
const MIGRATION_LOCK = 4_825_102_117;

/**
 * A SQLite or PostgreSQL database: `new Database("sqlite://app.db")`, or `postgres://…`. It connects for the
 * first statement, or before the app takes requests with `app.with(database)`, which also closes it at the end.
 *
 * It also takes a `Bun.SQL` for PostgreSQL that your app has already, such as for an ORM. That one stays yours to
 * close.
 *
 * With SQLite, statements that other processes are in the way of wait for up to 5 seconds. Foreign keys are
 * checked, which SQLite doesn't do by itself.
 */
export class Database implements Resource {
  /** Whether other processes see the same data, which they don't if it is only in memory. */
  readonly isShared: boolean;
  /**
   * Runs statements: `` await sql`SELECT * FROM users WHERE id = ${id}` ``. In the function of a `transaction`,
   * and in all that it calls, statements are a part of that transaction.
   */
  readonly sql: Sql;
  readonly #url: string;
  readonly #sqlite: SqliteConnection | undefined;
  /** For SQLite, there is one only once someone asks for it. */
  #connection: SQL | undefined;
  /** Whether the connection is someone else's, who also closes it. */
  readonly #isBorrowed: boolean = false;
  readonly #root: PostgresScope | SqliteScope;
  readonly #current = new AsyncLocalStorage<Transaction>();
  readonly #options: DatabaseOptions;
  readonly #frameworkMigrations: Migration[] = [];
  /** The transactions that aren't within others. */
  readonly #underWay = new Set<Promise<unknown>>();
  #opening: Promise<void> | undefined;
  #isOpen = false;
  #isClosed = false;

  constructor(from: string | SQL, options: DatabaseOptions = {}) {
    this.#options = options;
    if (typeof from !== "string") {
      if (from.options.adapter !== "postgres") {
        throw new TypeError(
          "only a connection to PostgreSQL can be shared, so give the URL of any other database",
        );
      }
      this.isShared = true;
      this.#url = "";
      this.#isBorrowed = true;
      this.#connection = from;
      this.#root = new PostgresScope(from);
      this.sql = this.#createSql(from);
      return;
    }
    const url = from;
    const { maxConnections = 10 } = options;
    const match = URLS.exec(url);
    // The URL may have a password, so the error doesn't repeat it.
    if (!match) throw new TypeError("the URL of a database starts with sqlite:// or postgres://");
    const [, isSqlite, file = ""] = match;
    this.isShared = !isSqlite || !IN_MEMORY.test(file);
    if (isSqlite && this.isShared) mkdirSync(dirname(file), { recursive: true });
    this.#url = url;
    if (isSqlite) {
      this.#sqlite = new SqliteConnection(this.isShared ? file : ":memory:", /[?&]mode=ro\b/.test(url));
      this.#root = new SqliteScope(this.#sqlite);
      this.sql = this.#createSql(this.#sqlite.sql);
    } else {
      this.#connection = new SQL(url, { max: maxConnections });
      this.#root = new PostgresScope(this.#connection);
      this.sql = this.#createSql(this.#connection);
    }
  }

  #createSql(tag: Bun.SQL): Sql {
    return createSql(tag, async (build) => {
      if (!this.#isOpen && !this.isInTransaction) await this.start();
      return this.#scope.run(build);
    });
  }

  get adapter(): "sqlite" | "postgres" {
    return this.#root instanceof SqliteScope ? "sqlite" : "postgres";
  }

  /** Whether this is called in the function of a transaction. */
  get isInTransaction(): boolean {
    return this.#current.getStore() !== undefined;
  }

  /**
   * Bun's own connection, for what `sql` doesn't have. With SQLite it is another one to the same file, so don't
   * write by it. A database in memory has none.
   */
  get connection(): SQL {
    if (!this.isShared) throw new Error("a database in memory has no other connection, so use `sql`");
    if (!this.#connection) {
      if (this.#isClosed) throw new Error("the database is closed");
      this.#connection = new SQL(this.#url);
    }
    return this.#connection;
  }

  /**
   * Runs a function whose statements all count, or none if it fails. Within another transaction, only what the
   * inner one did is undone when it fails.
   *
   * It holds a connection, and with SQLite nobody else can write in the meantime. So don't wait for anything
   * slow in it, such as another server.
   */
  async transaction<T>(task: () => PromiseLike<T> | T): Promise<T> {
    const outer = this.#current.getStore();
    if (!this.#isOpen && !outer) await this.start();
    const listeners: (() => void)[] = [];
    const done = (outer?.scope ?? this.#root).transaction((scope) =>
      this.#current.run({ scope, listeners }, async () => task()),
    );
    if (outer) {
      const result = await done;
      // What this did may still be undone by the outer one.
      outer.listeners.push(...listeners);
      return result;
    }
    this.#underWay.add(done);
    try {
      const result = await done;
      for (const listener of listeners) notify(listener);
      return result;
    } finally {
      this.#underWay.delete(done);
    }
  }

  /**
   * Calls the listener once the transaction around this is kept, and never if it is undone. Without one it does
   * so at once. Use it to tell others of a change, who could look for it too early otherwise:
   * `database.afterCommit(() => channel.publish("orders", order))`.
   */
  afterCommit(listener: () => void): void {
    const current = this.#current.getStore();
    if (current) current.listeners.push(listener);
    else listener();
  }

  /** @internal Has migrations of the framework run before those of the app. */
  "~addMigrations"(migrations: readonly Migration[]): void {
    if (this.#opening)
      throw new Error("the database is open already, so make what needs tables in it before");
    this.#frameworkMigrations.push(...migrations);
  }

  /** Connects, and runs the migrations that haven't run yet. */
  start(): Promise<void> {
    if (this.#isClosed) return Promise.reject(new Error("the database is closed"));
    // If this fails, the next statement tries again.
    this.#opening ??= this.#open().catch((error) => {
      this.#opening = undefined;
      throw error;
    });
    return this.#opening;
  }

  /** Closes all connections, once the transactions that are under way have ended. */
  async stop(): Promise<void> {
    if (this.#isClosed) return;
    this.#isClosed = true;
    await this.#opening?.catch(() => {});
    this.#isOpen = false;
    while (this.#underWay.size > 0) await Promise.allSettled(this.#underWay);
    this.#sqlite?.close();
    if (!this.#isBorrowed) await this.#connection?.end();
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.stop();
  }

  get #scope(): Scope {
    return this.#current.getStore()?.scope ?? this.#root;
  }

  async #open(): Promise<void> {
    if (clusterLink() && !this.isShared) {
      throw new Error("each process would have a database of its own, so use a file or PostgreSQL");
    }
    const root = this.#root;
    if (root instanceof SqliteScope) {
      const pragmas = ["busy_timeout = 0", "journal_mode = WAL", "synchronous = NORMAL", "foreign_keys = ON"];
      for (const pragma of pragmas) await root.run((sql) => sql.unsafe(`PRAGMA ${pragma}`));
    } else await root.run((sql) => sql`SELECT 1`);
    const { migrations } = this.#options;
    const own = migrations === undefined ? [] : await readMigrations(migrations);
    await this.#migrate([...this.#frameworkMigrations, ...own]);
    this.#isOpen = true;
  }

  async #migrate(migrations: readonly Migration[]): Promise<void> {
    const root = this.#root;
    // The database isn't open yet, so this can't go by `this.sql`.
    const current = new AsyncLocalStorage<Scope>();
    const sql = createSql(this.#sqlite?.sql ?? this.#connection!, (build) => current.getStore()!.run(build));
    await migrate(sql, migrations, (task) => {
      if (root instanceof PostgresScope) {
        return root.transaction((scope) =>
          current.run(scope, async () => {
            await sql`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`;
            await task();
          }),
        );
      }
      // Some changes in SQLite need a table to be replaced, which would delete the rows that refer to it.
      return root.transactionWithoutForeignKeys((scope) =>
        current.run(scope, async () => {
          await task();
          const [broken] = await sql`PRAGMA foreign_key_check`;
          if (broken) throw new Error(`a row of ${broken.table} refers to a missing one in ${broken.parent}`);
        }),
      );
    });
  }
}

const DUPLICATES = new Set(["SQLITE_CONSTRAINT_UNIQUE", "SQLITE_CONSTRAINT_PRIMARYKEY", "23505"]);

/** Whether a statement failed because a row with the same key or unique value is there already. */
export function isDuplicate(error: unknown): boolean {
  const { code, errno } = (error ?? {}) as { code?: unknown; errno?: unknown };
  return DUPLICATES.has(String(code)) || DUPLICATES.has(String(errno));
}
