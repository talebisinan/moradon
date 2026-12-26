/** Puts the parts together. Tests do that too, with a database of their own. */
import { App, Channel, type Database, type PostgresBus } from "moradon";
import { type Note, Notes } from "./notes/notes.ts";
import { noteRoutes } from "./notes/routes.ts";
import { SqlNotes } from "./notes/sql-notes.ts";

export function createApp(database: Database, bus?: PostgresBus) {
  const written = new Channel<Note>("notes", bus && { bus });
  const notes = new Notes(new SqlNotes(database), (note) => written.publish("written", note));

  return new App()
    .with(database)
    .with(bus)
    .get("/health", async (c) => {
      await database.sql`SELECT 1`;
      return c.text("ok");
    })
    .route("/api/notes", noteRoutes(notes, written))
    .docs("/api/docs", { title: "my-app" });
}

export type MyApp = ReturnType<typeof createApp>;
