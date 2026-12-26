import type { Database, Sql } from "moradon";
import type { Note, NoteRepository } from "./notes.ts";

interface Row {
  readonly id: string;
  readonly owner_id: string;
  readonly text: string;
  /** PostgreSQL gives a `BIGINT` as text. */
  readonly written_at: number | string;
}

const toNote = ({ id, owner_id, text, written_at }: Row): Note => ({
  id,
  ownerId: owner_id,
  text,
  writtenAt: Number(written_at),
});

/** Keeps notes in SQLite or PostgreSQL. */
export class SqlNotes implements NoteRepository {
  readonly #sql: Sql;

  constructor({ sql }: Database) {
    this.#sql = sql;
  }

  async add({ id, ownerId, text, writtenAt }: Note): Promise<void> {
    await this.#sql`INSERT INTO notes ${this.#sql({ id, owner_id: ownerId, text, written_at: writtenAt })}`;
  }

  async latest(ownerId: string, count: number): Promise<Note[]> {
    const rows = await this.#sql<Row>`
      SELECT * FROM notes WHERE owner_id = ${ownerId} ORDER BY written_at DESC, id LIMIT ${count}`;
    return rows.map(toNote);
  }

  async delete(ownerId: string, id: string): Promise<boolean> {
    const { count } = await this.#sql`DELETE FROM notes WHERE id = ${id} AND owner_id = ${ownerId}`;
    return count > 0;
  }
}
