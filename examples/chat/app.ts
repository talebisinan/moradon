/** The chat as it runs: reads the settings and passes them on. */
import { Database, settings } from "moradon";
import { z } from "zod";
import { createApp } from "./create-app.ts";

const { DATABASE_URL } = settings({ DATABASE_URL: z.string().default("sqlite://chat.db") });

const app = createApp(new Database(DATABASE_URL, { migrations: new URL("./migrations/", import.meta.url) }));

export default app;
