/** The app as it runs: reads the settings and passes them on. */
import { createMailer, Database, settings } from "moradon";
import { z } from "zod";
import { createApp } from "./create-app.ts";

const { DATABASE_URL, SMTP_URL, ORIGIN } = settings({
  DATABASE_URL: z.string().default("sqlite://bookings.db"),
  /** The mail server. Not needed in development, where emails are printed. */
  SMTP_URL: z.string().optional(),
  /** The address that links in emails begin with. */
  ORIGIN: z.string().default("http://localhost:3000"),
});

const { app } = createApp({
  database: new Database(DATABASE_URL, { migrations: new URL("./migrations/", import.meta.url) }),
  mailer: createMailer({ url: SMTP_URL, from: "Bookings <bookings@example.com>" }),
  origin: ORIGIN,
});

export default app;
