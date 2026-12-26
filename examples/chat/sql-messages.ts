import type { Database } from "moradon";
import type { ChatMessage, MessageRepository } from "./chat.ts";

interface Row {
  readonly sender: string;
  readonly text: string;
  readonly at: number | string;
}

/** Keeps messages in SQLite or PostgreSQL, so that all processes have the same ones. */
export class SqlMessages implements MessageRepository {
  readonly #sql: Database["sql"];

  constructor({ sql }: Database) {
    this.#sql = sql;
  }

  async add({ from, text, at }: ChatMessage): Promise<void> {
    await this.#sql`INSERT INTO messages ${this.#sql({ sender: from, text, at })}`;
  }

  async latest(count: number): Promise<ChatMessage[]> {
    const rows = await this.#sql<Row>`SELECT sender, text, at FROM messages ORDER BY at DESC LIMIT ${count}`;
    // PostgreSQL gives a `BIGINT` as text.
    return rows.map(({ sender, text, at }) => ({ from: sender, text, at: Number(at) })).reverse();
  }
}
