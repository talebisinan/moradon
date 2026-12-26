import { Database } from "bun:sqlite";
import type { Note, NoteRepository } from "./notes.ts";

export class SqliteNotes implements NoteRepository {
  readonly #database: Database;

  constructor(file = ":memory:") {
    this.#database = new Database(file, { create: true, strict: true });
    this.#database.run("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)");
  }

  add(text: string): Note {
    return this.#database.query<Note, [string]>("INSERT INTO notes (text) VALUES (?) RETURNING *").get(text)!;
  }

  find(id: number): Note | undefined {
    return this.#database.query<Note, [number]>("SELECT * FROM notes WHERE id = ?").get(id) ?? undefined;
  }

  list(): Note[] {
    return this.#database.query<Note, []>("SELECT * FROM notes ORDER BY id").all();
  }
}
