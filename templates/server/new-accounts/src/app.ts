/** The app as it runs: its settings, and what it uses because of them. */
import { createMailer, Database, Jobs, PostgresBus, settings } from "moradon";
import { z } from "zod";
import { createApp } from "./create-app.ts";

const { DATABASE_URL, ORIGIN, SMTP_URL, MAIL_FROM } = settings({
  DATABASE_URL: z.string().default("sqlite://data/app.db"),
  /** Where people open the app. Links in emails start with it. */
  ORIGIN: z.url().default("http://localhost:3000"),
  /** The server for email. While you develop you don't need one, and emails are printed. */
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default("my-app <my-app@localhost>"),
});

const migrations = new URL("../migrations/", import.meta.url);

const database = new Database(DATABASE_URL, { migrations });

export default createApp({
  database,
  jobs: new Jobs({ database }),
  // With SQLite there is one server, whose processes hear of each other without this.
  bus: database.adapter === "postgres" ? new PostgresBus(database) : undefined,
  mailer: createMailer({ url: SMTP_URL, from: MAIL_FROM }),
  origin: ORIGIN,
});
