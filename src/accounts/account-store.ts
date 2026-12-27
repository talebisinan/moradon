import type { Database } from "../database/database.ts";
import type { Migration } from "../database/migrations.ts";
import type { Sql } from "../database/query.ts";

/** Someone with an account. Whatever else an app knows of them goes into a table of its own. */
export interface User {
  readonly id: string;
  /** In lower case. Its owner has opened a link that was sent there. */
  readonly email: string;
  /** In milliseconds since 1970, as all times here. */
  readonly createdAt: number;
}

/** An account as a list of all accounts shows it. */
export interface ListedUser extends User {
  /** How many places it is logged in at. */
  readonly devices: number;
  /** When it was last used at any of them. Null when it is logged in nowhere. */
  readonly lastSeenAt: number | null;
}

/** A place where someone is logged in. */
export interface Device {
  readonly id: string;
  /** Such as `Firefox on Windows`. */
  readonly name: string;
  readonly ip: string | null;
  readonly createdAt: number;
  /** Up to 5 minutes old. */
  readonly lastSeenAt: number;
}

export interface Login {
  readonly user: User;
  readonly sessionId: string;
  readonly lastSeenAt: number;
  readonly expiresAt: number;
}

/** What someone who opens a link from an email may do. */
export interface Permit {
  readonly kind: "set-password" | "change-email";
  readonly email: string;
  /** Whose email changes. */
  readonly accountId: string | null;
}

const MIGRATIONS: readonly Migration[] = [
  {
    name: "moradon/accounts/1",
    text: `
      CREATE TABLE moradon_accounts (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL, created_at BIGINT NOT NULL);
      CREATE TABLE moradon_account_sessions (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES moradon_accounts (id) ON DELETE CASCADE,
        device TEXT NOT NULL, ip TEXT,
        created_at BIGINT NOT NULL, last_seen_at BIGINT NOT NULL, expires_at BIGINT NOT NULL);
      CREATE INDEX moradon_account_sessions_account ON moradon_account_sessions (account_id);
      CREATE INDEX moradon_account_sessions_expiry ON moradon_account_sessions (expires_at);
      CREATE TABLE moradon_account_links (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, email TEXT NOT NULL,
        account_id TEXT REFERENCES moradon_accounts (id) ON DELETE CASCADE, expires_at BIGINT NOT NULL);
      CREATE INDEX moradon_account_links_email ON moradon_account_links (email);
      CREATE INDEX moradon_account_links_expiry ON moradon_account_links (expires_at);`,
  },
];

const toUser = (row: any): User => ({ id: row.id, email: row.email, createdAt: Number(row.created_at) });

/** Keeps accounts in SQLite or PostgreSQL. All ids of sessions and links are hashes of the real ones. */
export class AccountStore {
  readonly #sql: Sql;
  readonly #isPostgres: boolean;
  readonly #changed: (accountId: string) => void;

  /** `onChanged` hears of accounts whose logins may be others now, once that is kept. */
  constructor(database: Database, onChanged: (accountId: string) => void = () => {}) {
    this.#changed = (accountId) => database.afterCommit(() => onChanged(accountId));
    database["~addMigrations"](MIGRATIONS);
    this.#sql = database.sql;
    this.#isPostgres = database.adapter === "postgres";
  }

  async find(
    by: { readonly email: string } | { readonly id: string },
  ): Promise<(User & { password: string }) | undefined> {
    const where = "email" in by ? this.#sql`email = ${by.email}` : this.#sql`id = ${by.id}`;
    const [row] = await this.#sql`SELECT * FROM moradon_accounts WHERE ${where}`;
    return row && { ...toUser(row), password: row.password };
  }

  /** Every account, the oldest first, with where it is logged in right now. */
  async all(now: number): Promise<ListedUser[]> {
    const rows = await this.#sql`
      SELECT account.id, account.email, account.created_at, COUNT(session.id) AS devices, MAX(session.last_seen_at) AS last_seen_at
      FROM moradon_accounts account
      LEFT JOIN moradon_account_sessions session ON session.account_id = account.id AND session.expires_at > ${now}
      GROUP BY account.id, account.email, account.created_at
      ORDER BY account.created_at, account.email`;
    return rows.map((row: any) => ({
      ...toUser(row),
      devices: Number(row.devices),
      lastSeenAt: row.last_seen_at === null ? null : Number(row.last_seen_at),
    }));
  }

  async add({ id, email, createdAt }: User, password: string): Promise<void> {
    await this
      .#sql`INSERT INTO moradon_accounts ${this.#sql({ id, email, password, created_at: createdAt })}`;
  }

  async setPassword(id: string, password: string): Promise<void> {
    await this.#sql`UPDATE moradon_accounts SET password = ${password} WHERE id = ${id}`;
  }

  /**
   * Sets a password if the old one still is what it was, and tells whether so. Until the end of the transaction
   * nobody else can change it, so this also makes sure that it stays the same.
   */
  async replacePassword(id: string, oldHash: string, newHash: string): Promise<boolean> {
    const { count } = await this.#sql`
      UPDATE moradon_accounts SET password = ${newHash} WHERE id = ${id} AND password = ${oldHash}`;
    return count > 0;
  }

  async setEmail(id: string, email: string): Promise<void> {
    await this.#sql`UPDATE moradon_accounts SET email = ${email} WHERE id = ${id}`;
    this.#changed(id);
  }

  async delete(id: string): Promise<void> {
    await this.#sql`DELETE FROM moradon_accounts WHERE id = ${id}`;
    this.#changed(id);
  }

  async addSession(
    id: string,
    accountId: string,
    device: Omit<Device, "id">,
    expiresAt: number,
  ): Promise<void> {
    const { name, ip, createdAt, lastSeenAt } = device;
    await this.#sql`
      INSERT INTO moradon_account_sessions ${this.#sql({
        id,
        account_id: accountId,
        device: name,
        ip,
        created_at: createdAt,
        last_seen_at: lastSeenAt,
        expires_at: expiresAt,
      })}`;
  }

  async findLogin(sessionId: string, now: number): Promise<Login | undefined> {
    const [row] = await this.#sql`
      SELECT account.id, account.email, account.created_at, session.last_seen_at, session.expires_at
      FROM moradon_account_sessions session JOIN moradon_accounts account ON account.id = session.account_id
      WHERE session.id = ${sessionId} AND session.expires_at > ${now}`;
    if (!row) return undefined;
    const [lastSeenAt, expiresAt] = [Number(row.last_seen_at), Number(row.expires_at)];
    return { user: toUser(row), sessionId, lastSeenAt, expiresAt };
  }

  async touchSession(id: string, ip: string | null, lastSeenAt: number, expiresAt: number): Promise<void> {
    await this.#sql`
      UPDATE moradon_account_sessions SET ip = ${ip}, last_seen_at = ${lastSeenAt}, expires_at = ${expiresAt}
      WHERE id = ${id}`;
  }

  async devicesOf(accountId: string, now: number): Promise<Device[]> {
    const rows = await this.#sql`
      SELECT * FROM moradon_account_sessions WHERE account_id = ${accountId} AND expires_at > ${now}
      ORDER BY last_seen_at DESC, id`;
    return rows.map((row) => ({
      id: row.id,
      name: row.device,
      ip: row.ip,
      createdAt: Number(row.created_at),
      lastSeenAt: Number(row.last_seen_at),
    }));
  }

  /** Gives those of the sessions that are still there. */
  async liveSessions(ids: readonly string[], now: number): Promise<Set<string>> {
    const rows = await this.#sql<{ id: string }>`
      SELECT id FROM moradon_account_sessions WHERE id IN ${this.#sql([...ids])} AND expires_at > ${now}`;
    return new Set(rows.map(({ id }) => id));
  }

  /** Tells whether the account had that session. */
  async endSession(accountId: string, id: string): Promise<boolean> {
    const { count } = await this.#sql`
      DELETE FROM moradon_account_sessions WHERE account_id = ${accountId} AND id = ${id}`;
    this.#changed(accountId);
    return count > 0;
  }

  async endSessions(accountId: string, exceptId = ""): Promise<void> {
    await this
      .#sql`DELETE FROM moradon_account_sessions WHERE account_id = ${accountId} AND id <> ${exceptId}`;
    this.#changed(accountId);
  }

  async addLink(id: string, { kind, email, accountId }: Permit, expiresAt: number): Promise<void> {
    await this.#sql`
      INSERT INTO moradon_account_links ${this.#sql({ id, kind, email, account_id: accountId, expires_at: expiresAt })}`;
  }

  async findLink(id: string, kind: Permit["kind"]): Promise<Permit | undefined> {
    const [row] = await this.#sql`
      SELECT * FROM moradon_account_links WHERE id = ${id} AND kind = ${kind} AND expires_at > ${Date.now()}`;
    return row && { kind, email: row.email, accountId: row.account_id };
  }

  /**
   * Has others wait who change the same account by a link or its password, until the end of the transaction. Call
   * it first in those: PostgreSQL ends one of two transactions that wait for each other. SQLite has one at a time.
   */
  async lockLinks({ email, accountId }: Pick<Permit, "email" | "accountId">): Promise<void> {
    if (!this.#isPostgres) return;
    await this.#sql`
      SELECT id FROM moradon_account_links WHERE email = ${email} OR account_id = ${accountId} ORDER BY id FOR UPDATE`;
  }

  /** Uses a link up. Of several requests with the same link, only one gets it. */
  async takeLink(id: string): Promise<boolean> {
    const { count } = await this.#sql`DELETE FROM moradon_account_links WHERE id = ${id}`;
    return count > 0;
  }

  /** Has all links end that were sent to an address, or that would change the account's. */
  async endLinks(email: string, accountId: string): Promise<void> {
    await this.#sql`DELETE FROM moradon_account_links WHERE email = ${email} OR account_id = ${accountId}`;
  }

  async deleteExpired(now: number): Promise<void> {
    await this.#sql`DELETE FROM moradon_account_sessions WHERE expires_at <= ${now}`;
    await this.#sql`DELETE FROM moradon_account_links WHERE expires_at <= ${now}`;
  }
}
