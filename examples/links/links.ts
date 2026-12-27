/** Short codes for long addresses. */
import { type Database, isDuplicate, type Sql } from "moradon";

export interface Link {
  readonly code: string;
  readonly url: string;
  readonly clicks: number;
  readonly expires_at: string;
}

/** 32 characters without those that look alike, such as 0 and o. */
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789_";
const CODE_LENGTH = 7;
const DAY_MS = 86_400_000;
const TRIES = 5;

const randomCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(CODE_LENGTH)), (byte) => ALPHABET[byte % 32]).join("");

export class Links {
  readonly #sql: Sql;
  readonly #makeCode: () => string;

  constructor({ sql }: Database, makeCode = randomCode) {
    this.#sql = sql;
    this.#makeCode = makeCode;
  }

  async shorten(url: string, days: number): Promise<Link> {
    const expires_at = new Date(Date.now() + days * DAY_MS).toISOString();
    for (let tries = 1; ; tries++) {
      const link = { code: this.#makeCode(), url, clicks: 0, expires_at };
      try {
        await this.#sql`INSERT INTO links ${this.#sql(link)}`;
        return link;
      } catch (error) {
        // Two links got the same code. That is rare, and the next one will do.
        if (!isDuplicate(error) || tries === TRIES) throw error;
      }
    }
  }

  /** Gives the address behind a code and counts the click, in one statement so that no click is lost. */
  async follow(code: string): Promise<string | undefined> {
    const [link] = await this.#sql<Pick<Link, "url">>`
      UPDATE links SET clicks = clicks + 1
      WHERE code = ${code} AND expires_at > ${new Date().toISOString()}
      RETURNING url`;
    return link?.url;
  }

  async find(code: string): Promise<Link | undefined> {
    const [link] = await this.#sql<Link>`SELECT * FROM links WHERE code = ${code}`;
    return link;
  }

  /** Returns how many links it removed. */
  async removeExpired(now = new Date()): Promise<number> {
    const { count } = await this.#sql`DELETE FROM links WHERE expires_at <= ${now.toISOString()}`;
    return count;
  }
}
