/** The routes and the nightly clean-up. Tests call this with a database of their own. */
import { App, type Database, Jobs, log, rateLimit } from "moradon";
import { z } from "zod";
import { Links } from "./links.ts";

const NewLink = z.object({
  // Only web addresses. Others, such as javascript:, could harm whoever follows the link.
  url: z.url({ protocol: /^https?$/ }).max(2000),
  days: z.number().int().min(1).max(365).default(30),
});

export function createApp(database: Database, links = new Links(database)) {
  const jobs = new Jobs({ database });
  jobs.every("remove-expired-links", { cron: "0 3 * * *", timeZone: "UTC" }, async () => {
    log.info("expired links removed", { count: await links.removeExpired() });
  });

  // Making links is limited, following them isn't. So these routes are an app of their own.
  const admin = new App()
    .use(rateLimit({ name: "links", limit: 20, windowSeconds: 60 }))
    .post("/", { json: NewLink, docs: { summary: "Shorten an address" } }, async (c) => {
      const { url, days } = c.req.valid("json");
      return c.json(await links.shorten(url, days), 201);
    })
    .get("/:code", { docs: { summary: "See how often a link was followed" } }, async (c) => {
      const link = await links.find(c.req.param("code"));
      return link ? c.json(link) : c.json({ error: "there is no such link" }, 404);
    });

  return new App()
    .with(database)
    .with(jobs)
    .docs("/docs", { title: "Links" })
    .route("/links", admin)
    .get("/:code", { docs: { summary: "Follow a link" } }, async (c) => {
      const url = await links.follow(c.req.param("code"));
      if (!url) return c.text("This link doesn't exist, or not any more.", 404);
      c.header("cache-control", "no-store"); // or the browser wouldn't ask again, and clicks weren't counted
      return c.redirect(url);
    });
}
