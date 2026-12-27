/** The monitor as it runs: reads the settings and passes them on. */
import { Database, settings } from "moradon";
import { z } from "zod";
import { createParts } from "./create-app.ts";

const { DATABASE_URL, SITES, WEBHOOK_URL, WEBHOOK_SECRET } = settings({
  DATABASE_URL: z.string().default("sqlite://monitor.db"),
  /** With commas between them. They come from here and not from a form, so nobody can point the app elsewhere. */
  SITES: z
    .string()
    .default("https://example.com")
    .transform((list) => list.split(",").map((site) => site.trim())),
  WEBHOOK_URL: z.url().optional(),
  WEBHOOK_SECRET: z.string().min(16).optional(),
});

if (Boolean(WEBHOOK_URL) !== Boolean(WEBHOOK_SECRET)) {
  throw new Error("WEBHOOK_URL and WEBHOOK_SECRET are only of use together");
}

const { app } = createParts({
  database: new Database(DATABASE_URL, { migrations: new URL("./migrations/", import.meta.url) }),
  sites: SITES,
  ...(WEBHOOK_URL && WEBHOOK_SECRET && { webhook: { url: WEBHOOK_URL, secret: WEBHOOK_SECRET } }),
});

export default app;
