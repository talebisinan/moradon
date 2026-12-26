/** Puts the parts together. Tests do that too, with a database and a mailer of their own. */
import { Accounts, App, Channel, type Database, type Jobs, type Mailer, type PostgresBus } from "moradon";
import { type Note, Notes } from "./notes/notes.ts";
import { noteRoutes } from "./notes/routes.ts";
import { SqlNotes } from "./notes/sql-notes.ts";

export interface Parts {
  readonly database: Database;
  readonly jobs: Jobs;
  readonly mailer: Mailer;
  /** Carries live updates between servers, if there are several. */
  readonly bus?: PostgresBus | undefined;
  /** Such as `https://example.com`. */
  readonly origin: string;
}

export function createApp({ database, jobs, mailer, bus, origin }: Parts) {
  const accounts = new Accounts({ database, jobs, mailer, origin, appName: "my-app" });
  const written = new Channel<Note>("notes", bus && { bus });
  const notes = new Notes(new SqlNotes(database), (note) => written.publish(note.ownerId, note));

  // Anyone can see the list of routes, and sign up there. After `accounts.required`, only those with a login could.
  return new App()
    .with(database)
    .with(bus)
    .with(jobs)
    .get("/health", async (c) => {
      await database.sql`SELECT 1`;
      return c.text("ok");
    })
    .route("/api/account", accounts.routes)
    .docs("/api/docs", { title: "my-app" })
    .use(accounts.required)
    .route("/api/notes", noteRoutes(notes, written));
}

export type MyApp = ReturnType<typeof createApp>;
