/** The app as it runs: its settings, and what it uses because of them. */
import { Database, PostgresBus, settings } from "moradon";
import { z } from "zod";
import { createApp } from "./create-app.ts";

const { DATABASE_URL } = settings({
  DATABASE_URL: z.string().default("sqlite://data/app.db"),
});

const migrations = new URL("../migrations/", import.meta.url);

const database = new Database(DATABASE_URL, { migrations });

// With SQLite there is one server, whose processes hear of each other without this.
const bus = database.adapter === "postgres" ? new PostgresBus(database) : undefined;

export default createApp(database, bus);
