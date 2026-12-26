import { Context } from "./context.ts";
import { isDeveloping } from "./developing.ts";
import type { DocsInfo } from "./docs/open-api.ts";
import { docsRoutes } from "./docs/routes.ts";
import { HttpError, InvalidInputError } from "./errors.ts";
import { isJson } from "./json.ts";
import { log } from "./log.ts";
import { type MaybePromise, then } from "./maybe-promise.ts";
import type { Middleware, Next } from "./middleware.ts";
import { isAllowedOrigin } from "./origin.ts";
import { checkPath, type Join, join, type ParamsOf, type Path } from "./path.ts";
import { EventsReply, type Reply } from "./reply.ts";
import { HttpRequestSource, RequestReader, type RequestSource } from "./request.ts";
import type { Resource } from "./resource.ts";
import { type Match, Router } from "./router.ts";
import {
  type InputSource,
  type InputsOf,
  type OutputsOf,
  type RouteDocs,
  type RouteOptions,
  type Schemas,
  type TypesOf,
  validate,
} from "./schema.ts";
import {
  type Client,
  type SocketEvents,
  type SocketOptions,
  socketHandler,
  UpgradeReply,
  upgradeWith,
} from "./socket.ts";

/** How long a request may take by default. */
export const DEFAULT_REQUEST_SECONDS = 30;
const DEFAULT_REQUEST_MS = DEFAULT_REQUEST_SECONDS * 1000;

/** What a server decides about the requests that it takes. */
interface FetchSettings {
  /** How many proxies are in front. */
  readonly proxies?: number;
  /** How long a request may take if no `timeout` says otherwise. */
  readonly requestMs?: number;
}

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export type Method = (typeof METHODS)[number];

/** What the typed client knows of a route. */
export interface Endpoint<Inputs = unknown, R = unknown> {
  readonly inputs: Inputs;
  readonly reply: R;
}

/** An app's routes, by names such as `GET /users/:id`. They exist only in types. */
export type Routes = Record<string, Endpoint>;

export type Handler<Vars, P extends string, Inputs, R extends Reply> = (
  c: Context<Vars, ParamsOf<P>, Inputs>,
) => MaybePromise<R>;

/** Answers for an error, or returns nothing to leave it to the app around this one. */
export type ErrorHandler = (error: unknown, c: Context) => MaybePromise<Reply | undefined>;

type AnyContext = Context<any, any, any>;
type AnyMiddleware = Middleware<any>;
export type AnyApp = App<any, any, any>;
type AnyHandler = (c: AnyContext) => MaybePromise<Reply>;

/** Adds a route for one method. Schemas check the input first, and `c.req.valid` gives what they made of it. */
interface AddRoute<M extends Method, Vars, R extends Routes, Needs> {
  <P extends Path, A extends Reply>(
    path: P,
    handler: Handler<Vars, P, {}, A>,
  ): App<Vars, R & Record<`${M} ${P}`, Endpoint<{}, A>>, Needs>;
  <P extends Path, S extends RouteOptions, A extends Reply>(
    path: P,
    options: S,
    handler: Handler<Vars, P, OutputsOf<S>, A>,
  ): App<Vars, R & Record<`${M} ${P}`, Endpoint<InputsOf<S>, A>>, Needs>;
}

type TypeIn<S extends SocketOptions, K extends "receive" | "send", Side extends "input" | "output"> =
  TypesOf<S[K]> extends infer Types
    ? [Types] extends [never]
      ? unknown
      : Types extends Record<Side, infer T>
        ? T
        : unknown
    : never;

/** The messages of a route for sockets, as a client sees them. */
export interface Messages<ToServer = unknown, ToClient = unknown> {
  readonly toServer: ToServer;
  readonly toClient: ToClient;
}

type SetUpSocket<Vars, P extends string, In, Out> = (
  c: Context<Vars, ParamsOf<P>>,
) => MaybePromise<SocketEvents<In, Out>>;

/** Adds a route for sockets. The function runs for each client that connects, and says what to do then. */
interface AddSocketRoute<Vars, R extends Routes, Needs> {
  <P extends Path>(
    path: P,
    setUp: SetUpSocket<Vars, P, unknown, unknown>,
  ): App<Vars, R & Record<`WS ${P}`, Endpoint<Messages, never>>, Needs>;
  <P extends Path, S extends SocketOptions>(
    path: P,
    options: S,
    setUp: SetUpSocket<Vars, P, TypeIn<S, "receive", "output">, TypeIn<S, "send", "input">>,
  ): App<
    Vars,
    R &
      Record<`WS ${P}`, Endpoint<Messages<TypeIn<S, "receive", "input">, TypeIn<S, "send", "input">>, never>>,
    Needs
  >;
}

type Prefixed<Prefix extends string, R extends Routes> = {
  [K in keyof R as K extends `${infer M} ${infer P}` ? `${M} ${Join<Prefix, P>}` : never]: R[K];
};

interface Fetch {
  (request: Request): MaybePromise<Response>;
  (request: Request, server: Bun.Server<any>): MaybePromise<Response | undefined>;
}

/** Answers requests for `Bun.serve`. */
type Answer = (request: Request, server: Bun.Server<any>) => MaybePromise<Response | undefined>;

/** An app that can be part of one whose middleware sets at least the variables that this `Needs`. */
export interface Mountable<Needs, R extends Routes> {
  readonly "~needs": (vars: Needs) => void;
  readonly "~routes": R;
}

/** What an app decides for the routes in it, and in the apps that are mounted in it. */
interface Scope {
  onError?: ErrorHandler;
  notFound?: AnyHandler;
}

/** A part of an app. Its errors go to the scopes, from its own app's to the outermost. */
interface Scoped {
  readonly scopes: readonly Scope[];
}

interface Layer extends Scoped {
  readonly middleware: AnyMiddleware;
}

/** What runs around the handler for a path, from the outside in. */
interface Stack extends Scoped {
  readonly path: string;
  readonly layers: readonly Layer[];
}

interface Route extends Stack {
  readonly method: Method;
  readonly schemas: Schemas;
  readonly docs: RouteDocs | false;
  /** What its messages are like, if it opens a socket. */
  readonly socket: SocketOptions | undefined;
  readonly handler: AnyHandler;
}

interface Routers {
  readonly byMethod: ReadonlyMap<string, Router<Route>>;
  /** What runs around requests without a route, by the app that they would belong to. */
  readonly fallbacks: Router<Stack>;
}

/**
 * Routes, and what runs around them. The same app serves HTTP by `fetch`, and shared memory by `serveShm`.
 *
 * Each method gives the app back with its type extended, so chain them for typed variables and a typed client.
 * `new App<Vars>()` is for an app that relies on variables from the middleware of the app it is mounted in.
 */
export class App<Vars = {}, R extends Routes = {}, Needs = Vars> implements Mountable<Needs, R> {
  declare readonly "~needs": (vars: Needs) => void;
  declare readonly "~routes": R;

  readonly #routes: Route[] = [];
  readonly #mountedFallbacks: Stack[] = [];
  readonly #layers: Layer[] = [];
  readonly #scope: Scope = {};
  readonly #pages: Record<string, Bun.HTMLBundle> = {};
  /** What starts in this order, and stops in the opposite one. */
  readonly #resources = new Set<Resource>();
  /** Those who are connected to this app by a socket or events. */
  readonly #clients = new Set<Client>();
  /** Why nothing can be added any more. */
  #frozen: string | undefined;
  #routers: Routers | undefined;

  readonly get = this.#adder("GET");
  readonly post = this.#adder("POST");
  readonly put = this.#adder("PUT");
  readonly patch = this.#adder("PATCH");
  readonly delete = this.#adder("DELETE");
  readonly head = this.#adder("HEAD");
  readonly options = this.#adder("OPTIONS");

  /**
   * Adds a route for WebSockets. Middleware runs before the socket opens, so `c` has what it set:
   * `.ws("/echo", (c) => ({ message: (socket, message) => socket.send(message) }))`.
   */
  readonly ws: AddSocketRoute<Vars, R, Needs> = ((path: Path, ...rest: [any] | [SocketOptions, any]) => {
    const [options, setUp] = rest.length === 1 ? [{}, rest[0]] : rest;
    return this.#addRoute("GET", path, {}, upgradeWith(options, setUp), options);
  }) as never;

  /** What `Bun.serve` needs for the sockets. `serve` passes it on, and so does a default export. */
  readonly websocket = socketHandler;

  /** Runs middleware around the routes that are added after this, and around requests that have no route. */
  use(middleware: Middleware<Vars>): this;
  use<Adds>(middleware: Middleware<Adds>): App<Vars & Adds, R, Needs>;
  use(middleware: AnyMiddleware): unknown {
    this.#checkOpen();
    this.#layers.push({ middleware, scopes: [this.#scope] });
    return this;
  }

  /** Mounts another app, whose paths then start with this prefix. Nothing can be added to that app after. */
  route<Prefix extends Path, R2 extends Routes>(
    prefix: Prefix,
    app: Mountable<Vars, R2>,
  ): App<Vars, R & Prefixed<Prefix, R2>, Needs> {
    this.#checkOpen();
    checkPath(prefix);
    if (!(app instanceof App)) throw new TypeError("only an App can be mounted");
    if ((app as unknown) === this) throw new TypeError("an app can't be mounted in itself");
    (app as App).#mountIn(prefix, this.#layers, this.#scope, this.#routes, this.#mountedFallbacks);
    for (const [path, page] of Object.entries((app as App).#pages))
      this.page(join(prefix, path) as Path, page);
    for (const resource of (app as App).#resources) this.#resources.add(resource);
    return this as never;
  }

  /**
   * Serves an HTML file, such as `home` after `import home from "./home.html"`. Bun bundles what it loads,
   * including React. Middleware doesn't run for pages.
   *
   * If the page has links of its own, such as with React Router, give it a path such as `/*`. Then it opens for
   * all paths below that have no route.
   */
  page(path: Path, page: Bun.HTMLBundle): this {
    this.#checkOpen();
    checkPath(path);
    if (path in this.#pages) throw new TypeError(`there already is a page for "${path}"`);
    this.#pages[path] = page;
    return this;
  }

  /** What `Bun.serve` needs for the pages. `serve` passes it on, and so does a default export. */
  get routes(): Record<string, Bun.HTMLBundle | Answer> {
    return { ...this["~routesUnderPages"](this.fetch as Answer), ...this["~pages"] };
  }

  /** @internal The pages by their paths. One for `/app/*` is there for `/app` as well. */
  get "~pages"(): Record<string, Bun.HTMLBundle> {
    const pages = { ...this.#pages };
    for (const [path, page] of Object.entries(this.#pages)) {
      if (path.length > 2 && path.endsWith("/*")) pages[path.slice(0, -2)] ??= page;
    }
    return pages;
  }

  /** @internal `Bun.serve` prefers a page with `*` to `fetch`, so it needs to know the routes that go before. */
  "~routesUnderPages"(answer: Answer): Record<string, Answer> {
    const hasWildcard = Object.keys(this.#pages).some((path) => path.endsWith("*"));
    return hasWildcard ? Object.fromEntries(this.#routes.map(({ path }) => [path, answer])) : {};
  }

  /**
   * Shows what routes there are, those that are added later too: a page to read and try them at the path, and an
   * OpenAPI document at `openapi.json` below it, for tools and other languages. Middleware that comes before
   * runs for these too, so it can keep them from the public.
   */
  docs(path: Path, info: DocsInfo): this {
    this.#checkOpen();
    const routes = () =>
      this.#routes.map(({ method, path, schemas, docs, socket }) => ({
        method,
        path,
        schemas,
        docs,
        socket,
      }));
    return this.route(path, docsRoutes(path, info, routes) as never) as never;
  }

  /**
   * Has `serve` start something before the app takes requests, and stop it once all are answered, such as a
   * `Database`. What was added last stops first. Adding the same one again does nothing, and neither does `undefined`, for
   * what an app only has at times.
   */
  with(resource: Resource | undefined): this {
    this.#checkOpen();
    if (resource) this.#resources.add(resource);
    return this;
  }

  /** Runs once `serve` has stopped and all requests are answered. */
  onStop(handler: () => MaybePromise<void>): this {
    return this.with({ stop: handler });
  }

  /** Answers for errors of the routes and middleware in this app. */
  onError(handler: ErrorHandler): this {
    this.#checkOpen();
    this.#scope.onError = handler;
    return this;
  }

  /** Answers requests that have no route. */
  notFound(handler: (c: Context<Vars>) => MaybePromise<Reply>): this {
    this.#checkOpen();
    this.#scope.notFound = handler;
    return this;
  }

  /**
   * Answers an HTTP request, as `Bun.serve` needs it. So an app can be a module's default export. With a server,
   * the request may become a socket, and then there is no response.
   */
  readonly fetch: Fetch = this["~fetchWith"]();

  /** @internal Makes a `fetch` with the settings of one server, since several may serve the app. */
  "~fetchWith"({ proxies = 0, requestMs = DEFAULT_REQUEST_MS }: FetchSettings = {}): Fetch {
    return ((request: Request, server?: Bun.Server<unknown>) => {
      const source = new HttpRequestSource(request, server, proxies);
      return then(this["~handle"](source, requestMs), (reply) => {
        if (reply instanceof EventsReply) this.#keep(reply);
        if (!(reply instanceof UpgradeReply)) return reply["~toSecureResponse"]();
        // The same object, since what watches the reply finds the socket in it.
        const data = Object.assign(reply.state, { clients: this.#clients });
        if (server!.upgrade(request, { data, headers: reply.headers })) return undefined;
        return new Response("this is no valid request for a WebSocket", { status: 400 });
      });
    }) as Fetch;
  }

  /** Answers a request without a server, such as in a test. */
  async request(path: string, init?: RequestInit): Promise<Response> {
    return this.fetch(new Request(new URL(path, "http://localhost").href, init));
  }

  /** Answers a request, whatever carries it. Errors are replies too, so this doesn't throw. */
  handle(source: RequestSource): MaybePromise<Reply> {
    return this["~handle"](source, DEFAULT_REQUEST_MS);
  }

  /** @internal `handle` with the time that the server gives requests, unless a `timeout` says otherwise. */
  "~handle"(source: RequestSource, requestMs: number): MaybePromise<Reply> {
    this.#routers ??= this.#buildRouters();
    const { byMethod, fallbacks } = this.#routers;
    const { method, path } = source;
    let match = byMethod.get(method)?.find(path);
    if (!match && method === "HEAD") match = byMethod.get("GET")?.find(path);
    if (match) return run(match, protect(match.value.handler), source, requestMs);
    // The app's own fallback matches every path.
    const fallback = fallbacks.find(path)!;
    return run(fallback, (c) => this.#answerUnmatched(c, fallback.value.scopes), source, requestMs);
  }

  /** @internal */
  "~disconnectClients"(): void {
    for (const client of [...this.#clients]) client.end();
  }

  /** @internal Starts what the app needs, or nothing if a part of it fails. */
  async "~start"(): Promise<void> {
    this.#frozen ??= "it is being served";
    const started: Resource[] = [];
    try {
      for (const resource of this.#resources) {
        started.push(resource);
        await resource.start?.();
      }
    } catch (error) {
      await stopAll(started).catch((another) => log.error("something didn't stop", { error: another }));
      throw error;
    }
  }

  /** @internal */
  "~stop"(): Promise<void> {
    return stopAll([...this.#resources]);
  }

  #keep({ events }: EventsReply): void {
    this.#clients.add(events);
    void events.ended.then(() => this.#clients.delete(events));
  }

  #answerUnmatched(c: AnyContext, scopes: readonly Scope[]): MaybePromise<Reply> {
    const allowed: string[] = [];
    for (const [method, router] of this.#routers!.byMethod) if (router.find(c.req.path)) allowed.push(method);
    if (allowed.length > 0) {
      throw new HttpError(405, "method not allowed", { headers: { allow: allowed.join(", ") } });
    }
    const handler = scopes.find((scope) => scope.notFound)?.notFound;
    if (handler) return handler(c);
    throw new HttpError(404, "not found");
  }

  #adder<M extends Method>(method: M): AddRoute<M, Vars, R, Needs> {
    const add = (path: string, ...rest: [AnyHandler] | [RouteOptions, AnyHandler]) => {
      const [options, handler] = rest.length === 1 ? [{}, rest[0]] : rest;
      return this.#addRoute(method, path, options, handler);
    };
    return add as never;
  }

  #addRoute(
    method: Method,
    path: string,
    { docs = {}, ...schemas }: RouteOptions,
    handler: AnyHandler,
    socket?: SocketOptions,
  ): this {
    this.#checkOpen();
    checkPath(path);
    this.#routes.push({
      method,
      path,
      schemas,
      docs,
      socket,
      handler: checkInputs(schemas, handler),
      layers: [...this.#layers],
      scopes: [this.#scope],
    });
    return this;
  }

  #mountIn(
    prefix: string,
    layers: readonly Layer[],
    scope: Scope,
    routes: Route[],
    fallbacks: Stack[],
  ): void {
    this.#frozen = "it is mounted in another app";
    const widen = <T extends Scoped>(part: T): T => ({ ...part, scopes: [...part.scopes, scope] });
    const mount = <T extends Stack>(stack: T): T => ({
      ...widen(stack),
      path: join(prefix, stack.path),
      layers: [...layers, ...stack.layers.map(widen)],
    });
    routes.push(...this.#routes.map(mount));
    fallbacks.push(...this.#fallbacks().map(mount));
  }

  #fallbacks(): Stack[] {
    const own: Stack = {
      path: "/*",
      layers: [...this.#layers],
      scopes: [this.#scope],
    };
    return [own, ...this.#mountedFallbacks];
  }

  #buildRouters(): Routers {
    this.#frozen = "it already serves requests";
    const byMethod = new Map<string, Router<Route>>();
    for (const route of this.#routes) {
      let router = byMethod.get(route.method);
      if (!router) {
        router = new Router();
        byMethod.set(route.method, router);
      }
      router.add(route.path, route);
    }
    const fallbacks = new Router<Stack>();
    const paths = new Set<string>();
    for (const route of this.#fallbacks()) {
      // Of several apps at one prefix, the outermost or first answers.
      if (paths.has(route.path)) continue;
      paths.add(route.path);
      fallbacks.add(route.path, route);
    }
    return { byMethod, fallbacks };
  }

  #checkOpen(): void {
    if (this.#frozen) throw new Error(`the app can't be changed any more, since ${this.#frozen}`);
  }
}

/** Makes a handler that checks the inputs first. */
function checkInputs(schemas: Schemas, handler: AnyHandler): AnyHandler {
  const sources = (Object.keys(schemas) as InputSource[]).filter((source) => schemas[source]);
  // The body comes last, since it may still be on its way.
  sources.sort((a, b) => Number(a === "json") - Number(b === "json"));
  return sources.reduceRight<AnyHandler>((next, source) => {
    const schema = schemas[source]!;
    return (c) => {
      const checked = then(readInput(source, c), (value) => validate(source, schema, value));
      return then(checked, (value) => {
        c.req["~setValid"](source, value);
        return next(c);
      });
    };
  }, handler);
}

function readInput(source: InputSource, c: AnyContext): MaybePromise<unknown> {
  switch (source) {
    case "param":
      return c.req.params();
    case "query":
      return c.req.queries();
    case "json": {
      // Another site's form can send JSON to this one without asking the browser, but not with this type.
      if (!isJson(c.req.header("content-type"))) {
        throw new HttpError(415, "the body has to be application/json");
      }
      return c.req["~json"]();
    }
  }
}

/** Runs the middleware from the outermost to the innermost, and then the handler. */
function run(
  match: Match<Stack>,
  handler: AnyHandler,
  source: RequestSource,
  maxMs: number,
): MaybePromise<Reply> {
  const { layers } = match.value;
  const c: AnyContext = new Context(new RequestReader(source, match.names, match.values));
  const step = (index: number): MaybePromise<Reply> => {
    const layer = layers[index];
    const { scopes } = layer ?? match.value;
    try {
      const reply = layer ? runMiddleware(layer.middleware, c, () => step(index + 1)) : handler(c);
      return reply instanceof Promise ? reply.catch((error) => answerError(error, c, scopes)) : reply;
    } catch (error) {
      return answerError(error, c, scopes);
    }
  };
  const reply = step(0);
  if (!(reply instanceof Promise)) return reply;
  return c["~timeLimit"].guard(reply, maxMs, () => {
    log.warn("a request took too long", { method: source.method, path: source.path });
    return answerByDefault(new HttpError(503, "the request took too long"), c);
  });
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Refuses requests of other sites that would change something. `cors` may have allowed them before this. */
function protect(handler: AnyHandler): AnyHandler {
  return (c) => {
    if (!SAFE_METHODS.has(c.req.method) && !c.req["~isFromAllowedSite"] && !isAllowedOrigin(c.req)) {
      throw new HttpError(403, "this site may not send that request");
    }
    return handler(c);
  };
}

function runMiddleware(middleware: AnyMiddleware, c: AnyContext, runNext: Next): MaybePromise<Reply> {
  let inner: MaybePromise<Reply> | undefined;
  const next = () => {
    if (inner) throw new Error("middleware called next() twice");
    inner = runNext();
    return inner;
  };
  return then(middleware(c, next), (reply) => {
    const answer = reply ?? inner;
    if (!answer) throw new Error("middleware has to return a reply or call next()");
    return answer;
  });
}

/** Asks each app for a reply to the error, from the innermost to the outermost. */
function answerError(error: unknown, c: AnyContext, scopes: readonly Scope[]): MaybePromise<Reply> {
  for (const [i, { onError }] of scopes.entries()) {
    if (!onError) continue;
    const outer = scopes.slice(i + 1);
    try {
      const reply = then(onError(error, c), (reply) => reply ?? answerError(error, c, outer));
      return reply instanceof Promise ? reply.catch((another) => answerError(another, c, outer)) : reply;
    } catch (another) {
      return answerError(another, c, outer);
    }
  }
  return answerByDefault(error, c);
}

/** Stops all of them, the last one first, even if some fail. */
async function stopAll(resources: readonly Resource[]): Promise<void> {
  const errors: unknown[] = [];
  for (const resource of resources.toReversed()) {
    try {
      await resource.stop?.();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw errors.length === 1 ? errors[0] : new AggregateError(errors);
}

function answerByDefault(error: unknown, c: AnyContext): Reply {
  if (!(error instanceof HttpError)) {
    log.error("a request failed", { method: c.req.method, path: c.req.path, error });
    // While developing, whoever sees the answer is who needs to know.
    const detail = isDeveloping() && error instanceof Error ? { detail: Bun.inspect(error) } : {};
    return c.json({ error: "internal server error", ...detail }, 500);
  }
  const issues = error instanceof InvalidInputError ? { issues: error.issues } : {};
  const reply = c.json({ error: error.message, ...issues }, error.status);
  for (const [name, value] of Object.entries(error.headers)) reply.headers.set(name, value);
  return reply;
}
