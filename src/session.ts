import type { Bus } from "./bus.ts";
import { Channel } from "./channel.ts";
import { CleanUpSchedule } from "./clean-up-schedule.ts";
import { clusterLink } from "./cluster/link.ts";
import { serializeCookie } from "./cookie.ts";
import type { Database } from "./database/database.ts";
import type { MaybePromise } from "./maybe-promise.ts";
import type { Middleware } from "./middleware.ts";
import { createSecret, hashSecret, isSecret } from "./session-id.ts";
import { ShortCache } from "./short-cache.ts";
import { SqlTable } from "./sql-table.ts";

export interface StoredSession {
  readonly data: unknown;
  /** In milliseconds since 1970. */
  readonly expiresAt: number;
}

/** Keeps sessions. The keys are hashes, so whoever reads the store can't take over a session. */
export interface SessionStore {
  /** Whether all processes that serve the app see the same sessions. */
  readonly isShared: boolean;
  /** Gives a session that hasn't expired. */
  get(key: string): MaybePromise<StoredSession | undefined>;
  create(key: string, session: StoredSession): MaybePromise<void>;
  /**
   * Changes a session, or does nothing if it has gone. Another request may have ended it in the meantime, and
   * must not have it come back.
   */
  update(key: string, session: StoredSession): MaybePromise<void>;
  /** Has a session last longer, without changing its data. */
  renew(key: string, expiresAt: number): MaybePromise<void>;
  delete(key: string): MaybePromise<void>;
}

export interface SessionOptions {
  readonly store: SessionStore;
  /** For how many seconds a session lasts without being used. Two weeks by default. */
  readonly maxAge?: number;
  /** Has browsers send the cookie over HTTPS only, or to localhost. Safari needs `false` even for localhost. */
  readonly secure?: boolean;
}

/** What the server remembers about one visitor. Changes are kept once the reply is made. */
export class Session<T> {
  #data: T | undefined;
  /** The one that the visitor sent, if it is known. */
  readonly #oldId: string | undefined;
  #id: string | undefined;
  #change: "none" | "renewed" | "updated" | "started" | "ended" = "none";

  /** @internal */
  constructor(id?: string, data?: T, needsRenewal = false) {
    this.#oldId = id;
    this.#id = id;
    this.#data = data;
    if (needsRenewal) this.#change = "renewed";
  }

  /** What is remembered, or nothing if there is no session. */
  get data(): T | undefined {
    return this.#data;
  }

  /** Starts a new session, such as after a login. A session from before ends, and so does its cookie. */
  start(data: T): void {
    this.#id = createSecret();
    this.#data = data;
    this.#change = "started";
  }

  /** Changes what the session remembers. If two requests do this at once, the later one counts. */
  update(data: T): void {
    if (this.#id === undefined) throw new Error("there is no session to update");
    this.#data = data;
    if (this.#change !== "started") this.#change = "updated";
  }

  /** Forgets the visitor, such as after a logout. */
  end(): void {
    this.#id = undefined;
    this.#data = undefined;
    this.#change = "ended";
  }

  /** @internal Stores the changes, and gives the id for the cookie: null to delete it, nothing to keep it. */
  async "~save"(store: SessionStore, expiresAt: number): Promise<string | null | undefined> {
    if (this.#change === "none") return undefined;
    if (this.#oldId !== undefined && this.#oldId !== this.#id) await store.delete(hashSecret(this.#oldId));
    if (this.#id === undefined) return null;
    const key = hashSecret(this.#id);
    if (this.#change === "started") await store.create(key, { data: this.#data, expiresAt });
    else if (this.#change === "updated") await store.update(key, { data: this.#data, expiresAt });
    else await store.renew(key, expiresAt);
    return this.#id;
  }
}

/**
 * Remembers visitors by a cookie, and gives handlers `c.get("session")`.
 */
export function session<T>(options: SessionOptions): Middleware<{ session: Session<T> }> {
  const { store, maxAge = 14 * 24 * 60 * 60, secure = true } = options;
  // Browsers only take a cookie with this prefix from the site itself, not from its subdomains.
  const name = secure ? "__Host-session" : "session";

  const load = async (id: string | undefined): Promise<Session<T>> => {
    const stored = isSecret(id) ? await store.get(hashSecret(id)) : undefined;
    if (!stored) return new Session();
    const isHalfOver = stored.expiresAt - Date.now() < (maxAge * 1000) / 2;
    return new Session(id, stored.data as T, isHalfOver);
  };

  return async (c, next) => {
    if (clusterLink() && !store.isShared) {
      throw new Error(
        "each process would have sessions of its own, so use SqlSessions with a file or a server",
      );
    }
    const session = await load(c.req.cookie(name));
    c.set("session", session);
    const reply = await next();
    const id = await session["~save"](store, Date.now() + maxAge * 1000);
    if (id !== undefined) {
      const cookie = serializeCookie(name, id ?? "", { secure, maxAge: id === null ? 0 : maxAge });
      reply.headers.append("set-cookie", cookie);
    }
    return reply;
  };
}

const CLEAN_UP_MS = 60_000;

/** Keeps sessions until the process ends. This is for tests and development, with one process. */
export class MemorySessions implements SessionStore {
  readonly isShared = false;
  readonly #sessions = new Map<string, StoredSession>();
  readonly #cleanUps = new CleanUpSchedule(CLEAN_UP_MS, { waitsFirst: true });

  get(key: string): StoredSession | undefined {
    const session = this.#sessions.get(key);
    return session && session.expiresAt > Date.now() ? session : undefined;
  }

  create(key: string, session: StoredSession): void {
    this.#sessions.set(key, session);
    const now = Date.now();
    if (!this.#cleanUps.takeIfDue(now)) return;
    for (const [key, { expiresAt }] of this.#sessions) if (expiresAt <= now) this.#sessions.delete(key);
  }

  update(key: string, session: StoredSession): void {
    if (this.#sessions.has(key)) this.#sessions.set(key, session);
  }

  renew(key: string, expiresAt: number): void {
    const session = this.#sessions.get(key);
    if (session) this.#sessions.set(key, { ...session, expiresAt });
  }

  delete(key: string): void {
    this.#sessions.delete(key);
  }
}

export interface SqlSessionsOptions {
  /**
   * For how many seconds each process may remember a session instead of asking the database again, 0 by default. A
   * change reaches the other processes a moment later, so a request right after a logout may still get through. If
   * that message is lost, it takes this long.
   */
  readonly cacheSeconds?: number;
  /**
   * Tells processes on other machines of changes, by default the one of `app.with(bus)`. Without any, they only
   * notice after `cacheSeconds`.
   */
  readonly bus?: Bus;
}

/** Keeps sessions in SQLite or PostgreSQL, in a table `moradon_sessions` that it makes itself. */
export class SqlSessions implements SessionStore {
  readonly isShared: boolean;
  readonly #table: SqlTable;
  readonly #database: Database;
  /** The rows as they are, so that no request gets an object that another one changes. */
  readonly #cache: ShortCache<{ readonly data: string; readonly expiresAt: number }>;
  /** Says which session has changed. */
  readonly #changes: Channel<string> | undefined;

  constructor(database: Database, { cacheSeconds = 0, bus }: SqlSessionsOptions = {}) {
    this.#database = database;
    this.#cache = new ShortCache(cacheSeconds);
    if (this.#cache.isOn) {
      this.#changes = new Channel("moradon/sessions", bus ? { bus } : {});
      this.#changes.subscribe("changed", (key) => this.#cache.delete(key), {
        onMissed: () => this.#cache.clear(),
      });
    }
    this.#table = new SqlTable(
      database,
      "moradon_sessions",
      "data TEXT NOT NULL, expires_at BIGINT NOT NULL",
    );
    this.isShared = this.#table.isShared;
  }

  async get(key: string): Promise<StoredSession | undefined> {
    // What a transaction sees may never count for others.
    const isCached = this.#cache.isOn && !this.#database.isInTransaction;
    this.#changes?.["~settle"]();
    const row = await (isCached ? this.#cache.get(key, () => this.#find(key)) : this.#find(key));
    return row && row.expiresAt > Date.now()
      ? { data: JSON.parse(row.data), expiresAt: row.expiresAt }
      : undefined;
  }

  async #find(key: string): Promise<{ data: string; expiresAt: number } | undefined> {
    const [row] = await this.#table.run(
      (sql) => sql`
        SELECT data, expires_at FROM moradon_sessions WHERE id = ${key} AND expires_at > ${Date.now()}`,
    );
    // PostgreSQL gives a `BIGINT` as text.
    return row && { data: row.data, expiresAt: Number(row.expires_at) };
  }

  /** Has all processes look for a session again. */
  #forget(key: string): void {
    if (this.#changes) this.#database.afterCommit(() => this.#changes!.publish("changed", key));
  }

  async create(key: string, { data, expiresAt }: StoredSession): Promise<void> {
    await this.#table.run(
      (sql) => sql`
        INSERT INTO moradon_sessions (id, data, expires_at) VALUES (${key}, ${JSON.stringify(data)}, ${expiresAt})`,
    );
  }

  async update(key: string, { data, expiresAt }: StoredSession): Promise<void> {
    await this.#table.run(
      (sql) => sql`
        UPDATE moradon_sessions SET data = ${JSON.stringify(data)}, expires_at = ${expiresAt} WHERE id = ${key}`,
    );
    this.#forget(key);
  }

  async renew(key: string, expiresAt: number): Promise<void> {
    await this.#table.run(
      (sql) => sql`UPDATE moradon_sessions SET expires_at = ${expiresAt} WHERE id = ${key}`,
    );
    this.#forget(key);
  }

  async delete(key: string): Promise<void> {
    await this.#table.run((sql) => sql`DELETE FROM moradon_sessions WHERE id = ${key}`);
    this.#forget(key);
  }
}
