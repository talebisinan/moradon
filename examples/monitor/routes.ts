import { App, type Channel } from "moradon";
import { z } from "zod";
import type { Check, Monitor } from "./monitor.ts";

/** The only topic of the channel. */
export const ALL = "all";

const Site = z.object({ url: z.string() });

export const monitorRoutes = (monitor: Monitor, news: Channel<Check>) =>
  new App()
    .get("/sites", { docs: { summary: "List the sites with their last check" } }, async (c) => {
      const sites = monitor.sites.map(async (url) => ({
        url,
        last: (await monitor.history(url, 1))[0] ?? null,
      }));
      return c.json(await Promise.all(sites));
    })
    .get(
      "/checks",
      { query: Site, docs: { summary: "List the last checks of a site" } },
      async (c, { query }) => c.json(await monitor.history(query.url)),
    )
    .get("/live", { docs: { summary: "Get each check as it happens" } }, (c) => c.events(news.listen(ALL)));
