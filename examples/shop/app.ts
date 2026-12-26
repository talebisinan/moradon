/** The shop as it runs: reads the settings and passes them on. */
import { createMailer, Database, settings } from "moradon";
import { z } from "zod";
import { createApp } from "./create-app.ts";

const { DATABASE_URL, SMTP_URL } = settings({
  DATABASE_URL: z.string().default("sqlite://shop.db"),
  /** The mail server. Not needed in development, where emails are printed. */
  SMTP_URL: z.string().optional(),
});

export default createApp({
  database: new Database(DATABASE_URL, { migrations: new URL("./migrations/", import.meta.url) }),
  mailer: createMailer({ url: SMTP_URL, from: "Shop <shop@example.com>" }),
});
