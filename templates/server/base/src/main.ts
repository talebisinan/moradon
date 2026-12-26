import { serve, settings } from "moradon";
import { z } from "zod";

const { PROXIES } = settings({
  /** How many proxies are in front, which say in a header whose request it is. */
  PROXIES: z.coerce.number().int().min(0).default(0),
});

await serve(new URL("./app.ts", import.meta.url), { proxies: PROXIES });
