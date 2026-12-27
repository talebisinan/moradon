/** Puts the parts together. Tests call this with a database, sites and a network of their own. */
import { App, Channel, type Database, Jobs } from "moradon";
import { alertJob, type Webhook } from "./alert.ts";
import { type Check, Monitor, type MonitorOptions } from "./monitor.ts";
import page from "./page.html";
import { ALL, monitorRoutes } from "./routes.ts";
import { SqlChecks } from "./sql-checks.ts";

export interface Parts extends Pick<MonitorOptions, "sites" | "fetch"> {
  readonly database: Database;
  /** Without one, changes are only shown on the page. */
  readonly webhook?: Webhook;
}

export function createParts({ database, webhook, ...options }: Parts) {
  const jobs = new Jobs({ database });
  const alert = webhook && alertJob(jobs, webhook);
  const news = new Channel<Check>("checks");
  const monitor = new Monitor({
    ...options,
    checks: new SqlChecks(database),
    onCheck: (check) => news.publish(ALL, check),
    onChange: async (check) => alert?.add(check),
  });
  // Once a minute for all processes together, however many serve the app.
  jobs.every("check-sites", { minutes: 1 }, ({ signal }) => monitor.checkAll(signal), { attempts: 1 });

  const app = new App().page("/", page).with(database).with(jobs).route("/api", monitorRoutes(monitor, news));
  return { app, jobs, monitor };
}

export type MonitorApp = ReturnType<typeof createParts>["app"];
