import { type AnyApp, DEFAULT_REQUEST_SECONDS } from "../app.ts";
import { connectChannels } from "../channel.ts";
import { log } from "../log.ts";
import { then } from "../maybe-promise.ts";
import { packedApp } from "../packed.ts";
import { EXTRA_IDLE_SECONDS, MAX_IDLE_SECONDS } from "../request.ts";
import { loadSharedMemory } from "./load-shared-memory.ts";
import { logged } from "./logged.ts";
import { servePages } from "./pages.ts";
import { DEFAULT_STOP_SECONDS, type ServeSettings } from "./settings.ts";

const DEFAULT_MAX_BODY_BYTES = 10 * 2 ** 20;

const MIN_IDLE_SECONDS = 60;

/** How long clients have to open new connections, which another process gets, before the old ones close. */
const HAND_OVER_MS = 300;

export interface StopOptions {
  /** Whether another process takes new requests. Then this one lets its clients go gently. */
  readonly isReplaced?: boolean;
}

/** Whatever carries requests to an app, and can finish those under way. */
export interface Door {
  /** Lets nobody new in, and resolves once everyone inside is served. */
  close(): Promise<void>;
  /** Ends everything now. */
  force(): void;
}

/** What a process shares with others that serve the same app. */
export interface Team {
  /** A folder for the files of pages. */
  readonly pagesFolder: string;
}

/** What has to be there before a server starts. */
interface Preparation {
  readonly routes: Bun.Serve.Routes<any, string>;
  readonly sharedMemory: Door | undefined;
}

/** Serves an app in this process. */
export class AppServer {
  readonly url: URL;
  readonly #app: AnyApp;
  readonly #web: Bun.Server<any>;
  readonly #sharedMemory: Door | undefined;
  readonly #stopMs: number;
  #isHandingOver = false;
  #stopped: Promise<void> | undefined;

  private constructor(app: AnyApp, settings: ServeSettings, isInTeam: boolean, preparation: Preparation) {
    const {
      port,
      hostname,
      tls,
      maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
      stopSeconds,
      logRequests = true,
      proxies = 0,
      requestSeconds = DEFAULT_REQUEST_SECONDS,
    } = settings;
    this.#app = app;
    this.#sharedMemory = preparation.sharedMemory;
    this.#stopMs = (stopSeconds ?? DEFAULT_STOP_SECONDS) * 1000;
    const own = app["~fetchWith"]({ proxies, requestMs: requestSeconds * 1000 });
    const answer = logRequests ? logged(own) : own;
    const fetch = (request: Request, server: Bun.Server<any>) => {
      const response = answer(request, server);
      return this.#isHandingOver ? then(response, sayGoodbye) : response;
    };
    const routes = { ...app["~routesUnderPages"](fetch), ...preparation.routes };
    this.#web = Bun.serve({
      ...(port !== undefined && { port }),
      ...(hostname !== undefined && { hostname }),
      ...(tls && { tls }),
      ...(isInTeam && { reusePort: true, development: false }),
      routes,
      fetch,
      websocket: app.websocket,
      maxRequestBodySize: maxBodyBytes,
      idleTimeout: idleSecondsFor(requestSeconds),
    });
    this.url = this.#web.url;
  }

  static async start(app: AnyApp, settings: ServeSettings, team?: Team): Promise<AppServer> {
    await app["~start"]();
    try {
      return await AppServer.#open(app, settings, team);
    } catch (error) {
      await app["~stop"]().catch((another) => log.error("something didn't stop", { error: another }));
      throw error;
    }
  }

  static async #open(app: AnyApp, settings: ServeSettings, team?: Team): Promise<AppServer> {
    // Otherwise the first clients could miss what other processes publish.
    await connectChannels();
    const pagesFolder = team?.pagesFolder ?? packedApp()?.pages;
    const routes = pagesFolder ? await servePages(app["~pages"], pagesFolder) : app["~pages"];
    const { shm, requestSeconds = DEFAULT_REQUEST_SECONDS } = settings;
    // Only this needs the native library.
    const sharedMemory =
      shm === undefined
        ? undefined
        : await (await loadSharedMemory()).openDoor(app, shm, {
            isOneOfMany: team !== undefined,
            requestMs: requestSeconds * 1000,
          });
    try {
      return new AppServer(app, settings, team !== undefined, { routes, sharedMemory });
    } catch (error) {
      sharedMemory?.force();
      throw error;
    }
  }

  /** Finishes what is under way, and has clients of sockets and events connect again elsewhere. */
  stop(options: StopOptions = {}): Promise<void> {
    this.#stopped ??= this.#stop(options);
    return this.#stopped;
  }

  async #stop({ isReplaced = false }: StopOptions): Promise<void> {
    if (isReplaced) {
      this.#isHandingOver = true;
      await Bun.sleep(HAND_OVER_MS);
    }
    const force = setTimeout(() => {
      this.#web.stop(true);
      this.#sharedMemory?.force();
    }, this.#stopMs);
    const closed = [this.#web.stop(), this.#sharedMemory?.close()];
    this.#app["~disconnectClients"]();
    await Promise.all(closed);
    clearTimeout(force);
    await this.#app["~stop"]();
  }
}

/** How long a connection may be silent, which it is while a request is answered. 0 allows any time. */
function idleSecondsFor(requestSeconds: number): number {
  const seconds = Math.max(MIN_IDLE_SECONDS, Math.ceil(requestSeconds) + EXTRA_IDLE_SECONDS);
  return requestSeconds === 0 || seconds > MAX_IDLE_SECONDS ? 0 : seconds;
}

/** Has the client use another connection for its next request. */
function sayGoodbye(response: Response | undefined): Response | undefined {
  response?.headers.set("connection", "close");
  return response;
}
