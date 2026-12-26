import { type AnyApp, App } from "../app.ts";
import { clusterLink } from "../cluster/link.ts";
import { type ClusterOptions, Supervisor } from "../cluster/supervisor.ts";
import { isDeveloping } from "../developing.ts";
import { log } from "../log.ts";
import { AppServer } from "./app-server.ts";
import { importApp } from "./import-app.ts";
import type { ServeSettings } from "./settings.ts";

export interface ServeOptions extends ServeSettings {
  /**
   * Whether to stop in order when the system asks for it by SIGTERM or SIGINT, and then end the process. True
   * by default.
   */
  readonly signals?: boolean;
}

export interface RunningApp extends AsyncDisposable {
  readonly url: URL;
  /** Resolves once this has stopped, and rejects if it had to give up. */
  readonly closed: Promise<void>;
  /** Takes no more requests, and ends once those under way are answered. */
  stop(): Promise<void>;
}

export interface RunningCluster extends RunningApp {
  /** The ids of the processes that serve the app. */
  readonly processes: readonly number[];
  /**
   * Replaces the processes one after the other by new ones, which load the app's code again. Requests under way
   * are finished. Under load, Linux may reset a few connections that weren't accepted yet, unless
   * `net.ipv4.tcp_migrate_req` is 1. If a new process doesn't start, the old ones stay and this rejects. SIGHUP
   * does the same.
   */
  reload(): Promise<void>;
}

/** @internal */
export interface Served {
  /** Resolves once this has stopped or given up, and never rejects. */
  readonly "~ended": Promise<void>;
}

/**
 * Serves an app in this process: `serve(app)`. For production, give it the module whose default export is the
 * app: `serve(new URL("./app.ts", import.meta.url))`. That runs the app in several processes, and replaces those
 * that crash or hang.
 */
export function serve(app: AnyApp, options?: ServeOptions): Promise<RunningApp>;
export function serve(module: URL, options?: ServeOptions & ClusterOptions): Promise<RunningCluster>;
export async function serve(
  app: AnyApp | URL,
  { signals = true, ...options }: ServeOptions & ClusterOptions = {},
): Promise<RunningApp> {
  const running = app instanceof App ? await serveHere(app, options) : await serveModule(app as URL, options);
  const { processes } = running as Partial<RunningCluster>;
  log.info(`serving ${running.url}`, { ...(processes && { processes: processes.length }), shm: options.shm });
  if (signals) handleSignals(running);
  return running;
}

async function serveHere(app: AnyApp, settings: ServeSettings): Promise<RunningApp & Served> {
  const server = await AppServer.start(app, settings);
  const { promise: closed, resolve, reject } = Promise.withResolvers<void>();
  const stop = () => {
    server.stop().then(resolve, reject);
    return closed;
  };
  const ended = closed.catch(() => {});
  // A promise of its own, so that a failure that nobody handles isn't silent.
  return { url: server.url, closed: closed.then(), stop, [Symbol.asyncDispose]: stop, "~ended": ended };
}

async function serveModule(
  module: URL,
  options: ServeSettings & ClusterOptions,
): Promise<RunningCluster & Served> {
  if (!(module instanceof URL))
    throw new TypeError("serve needs an App, or the URL of a module that has one");
  if (clusterLink())
    throw new Error("an app's module can't start more processes, so call serve in another one");
  if (!isDeveloping()) return Supervisor.start(module, options);
  // Here Bun sees which files the app has, so that it can start again when one of them changes.
  const { processes: _, hangSeconds: __, ...settings } = options;
  const running = await serveHere(await importApp(module), settings);
  const reload = () => Promise.reject(new Error("`moradon dev` loads new code by itself"));
  return { ...running, processes: [process.pid], reload };
}

function handleSignals(running: RunningApp & Served & Partial<RunningCluster>): void {
  let isStopping = false;
  const stop = () => {
    // Whoever asks twice doesn't want to wait.
    if (isStopping) process.exit(1);
    isStopping = true;
    running.stop().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  const reload = () => running.reload?.().catch((error) => log.error("the app wasn't reloaded", { error }));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  if (running.reload) process.on("SIGHUP", reload);
  const remove = () => {
    if (isStopping) return;
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    process.off("SIGHUP", reload);
  };
  void running["~ended"].then(remove);
}
