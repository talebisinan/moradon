import type { SqliteConnection } from "./sqlite.ts";

type Build = (sql: Bun.SQL) => PromiseLike<any>;

/** How long to wait for another process that writes to the same SQLite file. */
const MAX_WAIT_MS = 5_000;
const LONGEST_PAUSE_MS = 50;

/**
 * Where statements run: the database itself, or a transaction in it. While a transaction runs on the same
 * connection, everything else in the scope around it waits. Otherwise it would become a part of it.
 */
export abstract class Scope {
  /** Settles once the transaction that everything else waits for has ended. It never fails. */
  protected guest: Promise<unknown> | undefined;

  /** Runs one statement, once no transaction is in the way. */
  async run(build: Build): Promise<any> {
    while (this.guest) await this.guest;
    return this.execute(build);
  }

  /** Runs a transaction in this scope. If it fails, all that it did is undone. */
  abstract transaction<T>(task: (scope: Scope) => Promise<T>): Promise<T>;

  protected abstract execute(build: Build): PromiseLike<any>;

  /** Runs a task while everything else in this scope waits. */
  protected async alone<T>(task: () => Promise<T>): Promise<T> {
    while (this.guest) await this.guest;
    const done = task();
    this.guest = done.then(
      () => {},
      () => {},
    );
    try {
      return await done;
    } finally {
      this.guest = undefined;
    }
  }
}

/** A PostgreSQL database. Each transaction has a connection of its own there, so nothing has to wait. */
export class PostgresScope extends Scope {
  readonly #sql: Bun.SQL;

  constructor(sql: Bun.SQL) {
    super();
    this.#sql = sql;
  }

  transaction<T>(task: (scope: Scope) => Promise<T>): Promise<T> {
    return this.#sql.begin((sql) => new TransactionScope(sql).complete(task)) as Promise<T>;
  }

  protected execute(build: Build): PromiseLike<any> {
    return build(this.#sql);
  }
}

/**
 * A SQLite database, which has one connection for all but reading beside a transaction. SQLite's own way to wait
 * for other processes would block this whole process, so this tries again instead, and lets everything else go on
 * in the meantime.
 */
export class SqliteScope extends Scope {
  readonly #connection: SqliteConnection;
  readonly #sql: Bun.SQL;

  constructor(connection: SqliteConnection) {
    super();
    this.#connection = connection;
    this.#sql = connection.sql;
  }

  /** Whoever only reads needn't wait for a transaction, and sees what was there before it. */
  override async run(build: Build): Promise<any> {
    return (this.guest && this.#connection.readAside(build)) ?? super.run(build);
  }

  transaction<T>(task: (scope: Scope) => Promise<T>): Promise<T> {
    return this.alone(async () => {
      // This takes the right to write at once. Taking it later fails if someone else has written by then.
      await this.#retry(() => this.#sql.unsafe("BEGIN IMMEDIATE"));
      try {
        const result = await new TransactionScope(this.#sql).complete(task);
        await this.#retry(() => this.#sql.unsafe("COMMIT"));
        return result;
      } catch (error) {
        // Some errors have ended it already.
        await this.#sql.unsafe("ROLLBACK").catch(() => {});
        throw error;
      }
    });
  }

  /** Runs a transaction that doesn't check foreign keys. Nothing else may run meanwhile, or it wouldn't either. */
  async transactionWithoutForeignKeys<T>(task: (scope: Scope) => Promise<T>): Promise<T> {
    // SQLite ignores this within a transaction.
    await this.run((sql) => sql.unsafe("PRAGMA foreign_keys = OFF"));
    try {
      return await this.transaction(task);
    } finally {
      await this.run((sql) => sql.unsafe("PRAGMA foreign_keys = ON"));
    }
  }

  protected execute(build: Build): Promise<any> {
    return this.#retry(
      () => build(this.#sql),
      () => this.guest,
    );
  }

  /** Tries until no other process is in the way, and only while there is nobody to wait for in this one. */
  async #retry(attempt: () => PromiseLike<any>, guest?: () => Promise<unknown> | undefined): Promise<any> {
    const end = performance.now() + MAX_WAIT_MS;
    for (let tries = 0; ; tries++) {
      for (let waitFor = guest?.(); waitFor; waitFor = guest?.()) await waitFor;
      try {
        return await attempt();
      } catch (error) {
        if (!isBusy(error) || performance.now() > end) throw error;
        // At random, so that several processes don't keep meeting.
        await Bun.sleep(Math.random() * Math.min(2 ** tries, LONGEST_PAUSE_MS));
      }
    }
  }
}

const isBusy = (error: unknown) =>
  String((error as { code?: unknown } | undefined)?.code).startsWith("SQLITE_BUSY");

/** A transaction, or one within another. */
class TransactionScope extends Scope {
  readonly #sql: Bun.SQL;
  readonly #depth: number;
  #isOver = false;
  /** The first error of a statement, after which PostgreSQL wouldn't keep anything. */
  #failure: { readonly error: unknown } | undefined;

  constructor(sql: Bun.SQL, depth = 0) {
    super();
    this.#sql = sql;
    this.#depth = depth;
  }

  /** Does the whole task, and fails if anything in it did. */
  async complete<T>(task: (scope: Scope) => Promise<T>): Promise<T> {
    try {
      const result = await task(this);
      while (this.guest) await this.guest;
      if (!this.#failure) return result;
    } finally {
      this.#isOver = true;
    }
    throw new Error(
      "the transaction is undone, since a statement in it failed. Put what may fail in a transaction of its own within it",
      { cause: this.#failure.error },
    );
  }

  transaction<T>(task: (scope: Scope) => Promise<T>): Promise<T> {
    return this.alone(async () => {
      this.#checkOpen();
      const name = `moradon_${this.#depth}`;
      await this.#sql.unsafe(`SAVEPOINT ${name}`);
      try {
        const result = await new TransactionScope(this.#sql, this.#depth + 1).complete(task);
        await this.#sql.unsafe(`RELEASE ${name}`);
        return result;
      } catch (error) {
        await this.#sql.unsafe(`ROLLBACK TO ${name}`);
        await this.#sql.unsafe(`RELEASE ${name}`);
        throw error;
      }
    });
  }

  protected async execute(build: Build): Promise<any> {
    this.#checkOpen();
    try {
      return await build(this.#sql);
    } catch (error) {
      this.#failure ??= { error };
      throw error;
    }
  }

  #checkOpen(): void {
    if (this.#isOver) {
      throw new Error("the transaction has ended, so await everything in it before its function returns");
    }
  }
}
