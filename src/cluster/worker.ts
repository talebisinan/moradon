/** The program of a process that serves an app for its supervisor. */

import { log } from "../log.ts";
import { AppServer, type StopOptions } from "../serving/app-server.ts";
import { importApp } from "../serving/import-app.ts";
import { ClusterLink } from "./link.ts";
import { HUB_VARIABLE, WORKER_VARIABLE } from "./protocol.ts";

const hub = process.env[HUB_VARIABLE];
const worker = Number(process.env[WORKER_VARIABLE]);
if (!hub) throw new Error("this program is only for the processes that serve() starts");
// Programs that the app starts aren't workers.
delete process.env[HUB_VARIABLE];
delete process.env[WORKER_VARIABLE];

let server: AppServer | undefined;
let isStopping = false;

async function stop(options: StopOptions): Promise<void> {
  if (isStopping) return;
  isStopping = true;
  try {
    await server?.stop(options);
    await link.close();
  } catch (error) {
    fail(error);
  }
  process.exit(0);
}

function fail(error: unknown): never {
  log.error("this process gives up", { error });
  process.exit(1);
}

// A terminal sends these to every process, but what to do is up to the supervisor.
process.on("SIGINT", () => {});
process.on("SIGHUP", () => {});
// This is for one process alone, which the supervisor then replaces.
process.on("SIGTERM", () => void stop({ isReplaced: true }));

const { promise: started, resolve: start } = Promise.withResolvers<Parameters<StartOrder>[0]>();
type StartOrder = Parameters<typeof ClusterLink.open>[2]["start"];
const link = await ClusterLink.open(hub, worker, { start, stop: (message) => void stop(message) });

try {
  const { app: module, settings, team } = await started;
  server = await AppServer.start(await importApp(module), settings, team);
  link.ready();
} catch (error) {
  fail(error);
}
