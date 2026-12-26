import type { Database, Sql } from "moradon";
import type { Note, NoteRepository } from "./notes.ts";

interface Row {
  readonly id: string;
  readonly text: string;
  /** PostgreSQL gives a `BIGINT` as text. */
  readonly written_at: number | string;
}

const toNote = ({ id, text, written_at }: Row): Note => ({ id, text, writtenAt: Number(written_at) });

/** Keeps notes in SQLite or PostgreSQL. */
export class SqlNotes implements NoteRepository {
  readonly #sql: Sql;

  constructor({ sql }: Database) {
    this.#sql = sql;
  }

  async add({ id, text, writtenAt }: Note): Promise<void> {
    await this.#sql`INSERT INTO notes ${this.#sql({ id, text, written_at: writtenAt })}`;
  }

  async latest(count: number): Promise<Note[]> {
    const rows = await this.#sql<Row>`SELECT * FROM notes ORDER BY written_at DESC, id LIMIT ${count}`;
    return rows.map(toNote);
  }

  async delete(id: string): Promise<boolean> {
    const { count } = await this.#sql`DELETE FROM notes WHERE id = ${id}`;
    return count > 0;
  }
}
