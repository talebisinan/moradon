/** Serves the notes over HTTP, and over shared memory to other services on this machine. */
import { serve } from "moradon";
import { Notes } from "./notes.ts";
import { noteRoutes } from "./routes.ts";
import { SqliteNotes } from "./sqlite-notes.ts";

const app = noteRoutes(new Notes(new SqliteNotes()));

await serve(app, { shm: process.env.NOTES_SOCKET ?? "/tmp/notes.sock" });
