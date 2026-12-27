import { connectChannels } from "./channel.ts";
import { Context } from "./context.ts";
import { withHome, withWork } from "./current.ts";
import { isDeveloping } from "./developing.ts";
import type { DocsInfo } from "./docs/open-api.ts";
import { docsRoutes } from "./docs/routes.ts";
import { HttpError, type InputIssue, InvalidInputError } from "./errors.ts";
import { closeHome, type Home, openHome, tick } from "./home.ts";
import { isJson } from "./json.ts";
import { log } from "./log.ts";
import { type MaybePromise, then } from "./maybe-promise.ts";
import type { Middleware, Step } from "./middleware.ts";
import { isAllowedOrigin } from "./origin.ts";
import { checkPath, type Join, join, type ParamsOf, type Path } from "./path.ts";
import { EventsReply, HeaderList, JSON_TYPE, Reply } from "./reply.ts";
import { HttpRequestSource, RequestReader, type RequestSource } from "./request.ts";
import type { Resource } from "./resource.ts";
import { type Match, Router } from "./router.ts";
import {
  describeIssues,
  type InputSource,
  type InputsOf,
  type OutputsOf,
  type Result,
  type RouteDocs,
  type RouteOptions,
  type Schemas,
  type TypesOf,
} from "./schema.ts";
import {
  type Client,
  type SocketEvents,
  type SocketOptions,
  socketHandler,
  UpgradeReply,
  upgradeWith,
} from "./socket.ts";
import type { Outcome } from "./time-limit.ts";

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
  inputs: Inputs,
) => MaybePromise<R>;

/** Answers for an error, or returns nothing to leave it to the app around this one. */
export type ErrorHandler = (error: unknown, c: Context) => MaybePromise<Reply | undefined>;

type AnyContext = Context<any, any, any>;
type AnyMiddleware = Middleware<any>;
export type AnyApp = App<any, any, any>;
type AnyHandler = (c: AnyContext) => MaybePromise<Reply>;
type AnyRouteHandler = Handler<any, any, any, Reply>;

/** A class of errors, such as `OrderNotFound`. */
type ErrorClass = abstract new (...args: any[]) => Error;

/**
 * Adds a route for one method. Schemas check the input first, and the handler gets what they made of it:
 * `.post("/users", { json: NewUser }, (c, { json }) => c.json(users.add(json), 201))`.
 */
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
  /** Goes by the statuses first, and then asks the app's own handler. */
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

/** A stack with what answers inside all of its layers. */
interface Answering extends Stack {
  readonly handler: AnyHandler;
}

/** What a path stands for once the app serves requests. */
interface Target {
  /** Runs all the layers and the handler. */
  readonly answer: AnyHandler;
  /** Where errors of the outermost layer go. */
  readonly scopes: readonly Scope[];
  /** What it always answers, if nothing in the app sees such a request. That needs no context. */
  readonly refusal: Refusal | undefined;
}

interface Route extends Answering {
  readonly method: Method;
  readonly schemas: Schemas;
  readonly docs: RouteDocs | false;
  /** What its messages are like, if it opens a socket. */
  readonly socket: SocketOptions | undefined;
}

interface Routers {
  /** The one that nearly every request needs, which spares a lookup by its method. */
  readonly forGet: Router<Target> | undefined;
  readonly byMethod: ReadonlyMap<string, Router<Target>>;
  /** All paths that have a route, whatever its method. Most unknown paths need no other search. */
  readonly known: Router<true>;
  /** What answers requests without a route, by the app that they would belong to. */
  readonly unknownPath: Router<Target>;
  /** Its only match, if there is a single app and nothing in it sees such a request. That spares a search. */
  readonly unseen: Match<Target> | undefined;
  /** The same for paths that have a route for another method. */
  readonly wrongMethod: Router<Target>;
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
  /** The statuses of errors, by the prototypes of their classes. */
  readonly #statuses = new Map<object, number>();
  #errorHandler: ErrorHandler | undefined;
  readonly #pages: Record<string, Bun.HTMLBundle> = {};
  /** What starts in this order, and stops in the opposite one. */
  readonly #resources = new Set<Resource>();
  /** Those who are connected to this app by a socket or events. */
  readonly #clients = new Set<Client>();
  /** Why nothing can be added any more. */
  #frozen: string | undefined;
  #routers: Routers | undefined;
  /** Only there while the app is served, by this many servers. */
  #home: Home | undefined;
  #servers = 0;
  readonly #madeAt = tick();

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
  use<Adds>(step: Step<Vars, Adds>): App<Vars & Adds, R, Needs>;
  use(middleware: Middleware<Vars>): this;
  // A `Step` whose variables are missing would fit here otherwise, as if it set them itself.
  use<Adds>(middleware: Middleware<Adds> & { readonly "~adds"?: never }): App<Vars & Adds, R, Needs>;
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
   * `Database`. That also adds what it `uses`, such as the database of jobs. What was added last stops first. Adding
   * the same one again does nothing, and neither does `undefined`, for what an app only has at times.
   */
  with(resource: Resource | undefined): this {
    this.#checkOpen();
    // What is there already isn't gone through again, so that two that use each other come to an end.
    if (!resource || this.#resources.has(resource)) return this;
    for (const used of resource.uses ?? []) this.with(used);
    this.#resources.add(resource);
    return this;
  }

  /** Runs once `serve` has stopped and all requests are answered. */
  onStop(handler: () => MaybePromise<void>): this {
    return this.with({ stop: handler });
  }

  /**
   * Answers for errors of the routes and middleware in this app. With a class, it says what status its errors have,
   * and clients get their message: `.onError(OrderNotFound, 404)`. Of several classes that fit, the most specific
   * one counts. A function is asked for what no class fits, and can leave an error to the app around this one.
   */
  onError(type: ErrorClass, status: number): this;
  onError(handler: ErrorHandler): this;
  onError(...args: [ErrorHandler] | [ErrorClass, number]): this {
    this.#checkOpen();
    if (args.length === 1) [this.#errorHandler] = args;
    else {
      const [type, status] = args;
      if (this.#statuses.has(type.prototype)) throw new TypeError(`${type.name} has a status already`);
      if (!Number.isInteger(status) || status < 400 || status > 599) {
        throw new RangeError(`the status of an error is from 400 to 599, not ${status}`);
      }
      this.#statuses.set(type.prototype, status);
    }
    this.#scope.onError ??= (error, c) =>
      answerByStatus(error, c, this.#statuses) ?? this.#errorHandler?.(error, c);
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
      const { url, start, end } = source;
      // An address without a slash has only what `path` makes of it.
      const { value, names, values } =
        start < 0
          ? this.#find(source.method, source.path, 0, source.path.length)
          : this.#find(source.method, url, start, end);
      if (value.refusal) return this.#refuseUnseen(value.refusal, source);
      const c: AnyContext = new Context(new RequestReader(source, names, values));
      const reply = withWork(c, this.#home, answer, value, c);
      if (!(reply instanceof Promise)) return this.#respond(reply, request, server);
      const finish = (reply: Reply) => this.#respond(reply, request, server);
      return c["~timeLimit"].guard(reply, requestMs, new Late(c, value.scopes, finish));
    }) as Fetch;
  }

  /** Answers a request that nothing in the app sees. */
  #refuseUnseen(refusal: Refusal, source: RequestSource): Response {
    const isWrongMethod = refusal === WRONG_METHOD;
    const allow = isWrongMethod ? methodsOf(this.#routers!.byMethod, source.method, source.path) : undefined;
    return replyOf(refusal, allow)["~toSecureResponse"]();
  }

  #respond(reply: Reply, request: Request, server: Bun.Server<unknown> | undefined): Response | undefined {
    if (reply instanceof EventsReply) this.#keep(reply);
    if (!(reply instanceof UpgradeReply)) return reply["~toSecureResponse"]();
    // The same object, since what watches the reply finds the socket in it.
    const data = Object.assign(reply.state, { clients: this.#clients, home: this.#home });
    if (server!.upgrade(request, { data, headers: reply.headers })) return undefined;
    return new Response("this is no valid request for a WebSocket", { status: 400 });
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
    const { method, path } = source;
    const { value, names, values } = this.#find(method, path, 0, path.length);
    const c: AnyContext = new Context(new RequestReader(source, names, values));
    const reply = withWork(c, this.#home, answer, value, c);
    if (!(reply instanceof Promise)) return reply;
    return c["~timeLimit"].guard(reply, requestMs, new Late(c, value.scopes, (reply) => reply));
  }

  /** Finds what answers the path that is in `text` between `start` and `end`. */
  #find(method: string, text: string, start: number, end: number): Match<Target> {
    this.#routers ??= this.#buildRouters();
    const routers = this.#routers;
    let match = (method === "GET" ? routers.forGet : routers.byMethod.get(method))?.find(text, start, end);
    if (!match && method === "HEAD") match = routers.forGet?.find(text, start, end);
    if (match) return match;
    const { known, unknownPath, wrongMethod, unseen } = routers;
    // The app's own fallback matches every path.
    if (known.find(text, start, end)) return wrongMethod.find(text, start, end)!;
    return unseen ?? unknownPath.find(text, start, end)!;
  }

  /** @internal */
  "~disconnectClients"(): void {
    for (const client of [...this.#clients]) client.end();
  }

  /** @internal Starts what the app needs, or nothing if a part of it fails. */
  async "~start"(): Promise<void> {
    this.#frozen ??= "it is being served";
    const started: Resource[] = [];
    // Before anything starts, since that may listen to channels.
    this.#home ??= openHome([...this.#resources].find(({ channelBus }) => channelBus)?.channelBus);
    this.#servers++;
    try {
      for (const resource of this.#resources) {
        started.push(resource);
        await withHome(this.#home, () => resource.start?.());
      }
    } catch (error) {
      await stopAll(started).catch((another) => log.error("something didn't stop", { error: another }));
      this.#leaveHome();
      throw error;
    }
  }

  /** @internal */
  async "~stop"(): Promise<void> {
    try {
      await stopAll([...this.#resources]);
    } finally {
      this.#leaveHome();
    }
  }

  /** @internal Has the channels get what other processes publish. */
  "~connectChannels"(): Promise<void> {
    return connectChannels(this.#home!, this.#madeAt);
  }

  #leaveHome(): void {
    if (--this.#servers > 0 || !this.#home) return;
    closeHome(this.#home);
    this.#home = undefined;
  }

  #keep({ events }: EventsReply): void {
    this.#clients.add(events);
    void events.ended.then(() => this.#clients.delete(events));
  }

  #adder<M extends Method>(method: M): AddRoute<M, Vars, R, Needs> {
    const add = (path: string, ...rest: [AnyHandler] | [RouteOptions, AnyRouteHandler]) => {
      const [options, handler] = rest.length === 1 ? [{}, rest[0]] : rest;
      return this.#addRoute(method, path, options, handler);
    };
    return add as never;
  }

  #addRoute(
    method: Method,
    path: string,
    { docs = {}, ...schemas }: RouteOptions,
    handler: AnyRouteHandler,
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
      // Most routes have no schema, and need no further call.
      handler: Object.values(schemas).some(Boolean)
        ? (c) => handler(c, c.req["~inputs"])
        : (handler as AnyHandler),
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
    const byMethod = new Map<string, Router<Target>>();
    const known = new Router<true>();
    for (const route of this.#routes) {
      let router = byMethod.get(route.method);
      if (!router) {
        router = new Router();
        byMethod.set(route.method, router);
      }
      const throws = needsErrors(route.scopes);
      const checked = checkInputs(route.schemas, route.handler, throws);
      // A HEAD request may come to a route for GET, but both are safe.
      const handler = SAFE_METHODS.has(route.method) ? checked : protect(checked, throws);
      router.add(route.path, targetOf({ ...route, handler }));
      known.add(route.path, true, true);
    }
    const unknownPath = new Router<Target>();
    const wrongMethod = new Router<Target>();
    const paths = new Set<string>();
    for (const route of this.#fallbacks()) {
      // Of several apps at one prefix, the outermost or first answers.
      if (paths.has(route.path)) continue;
      paths.add(route.path);
      const { layers, scopes } = route;
      const isUnseen = layers.length === 0 && !needsErrors(scopes);
      const hasHandler = scopes.some((scope) => scope.notFound);
      const unknown = { ...route, handler: answerUnknownPath(scopes) };
      unknownPath.add(route.path, targetOf(unknown, isUnseen && !hasHandler ? NOT_FOUND : undefined));
      const wrong = { ...route, handler: answerWrongMethod(byMethod, scopes) };
      wrongMethod.add(route.path, targetOf(wrong, isUnseen ? WRONG_METHOD : undefined));
    }
    const own = unknownPath.find("/")!;
    const unseen = paths.size === 1 && own.value.refusal ? own : undefined;
    return { forGet: byMethod.get("GET"), byMethod, known, unknownPath, unseen, wrongMethod };
  }

  #checkOpen(): void {
    if (this.#frozen) throw new Error(`the app can't be changed any more, since ${this.#frozen}`);
  }
}

/** Why the app itself refuses a request. */
interface Refusal {
  readonly status: number;
  readonly message: string;
  /** The body, which is made only once. */
  readonly body: string;
}

const refusal = (status: number, message: string): Refusal => ({
  status,
  message,
  body: JSON.stringify({ error: message }),
});

const NOT_FOUND = refusal(404, "not found");
const WRONG_METHOD = refusal(405, "method not allowed");
const WRONG_TYPE = refusal(415, "the body has to be application/json");
const WRONG_SITE = refusal(403, "this site may not send that request");

/** Making an error takes longer than the rest of the request, so there is one only if an `onError` may see it. */
const needsErrors = (scopes: readonly Scope[]) => scopes.some((scope) => scope.onError);

/** `allow` is for the header of that name, which says what methods there are. */
function refuse(c: AnyContext, refusal: Refusal, throws: boolean, allow?: string): Reply {
  const { status, message, body } = refusal;
  if (throws) throw new HttpError(status, message, { headers: allow === undefined ? undefined : { allow } });
  const headers = c["~headers"];
  if (!headers) return replyOf(refusal, allow);
  const reply = new Reply(status, body, JSON_TYPE, headers);
  if (allow !== undefined) reply.headers.set("allow", allow);
  return reply;
}

/** Middleware may change the reply, so each request gets its own. */
function replyOf({ status, body }: Refusal, allow?: string): Reply {
  // The public type of `Reply` doesn't say that it takes such a list.
  const headers = allow === undefined ? undefined : new HeaderList([["allow", allow]]);
  return new Reply(status, body, JSON_TYPE, headers as unknown as Headers | undefined);
}

function refuseInput(
  c: AnyContext,
  source: InputSource,
  issues: readonly InputIssue[],
  throws: boolean,
): Reply {
  if (throws) throw new InvalidInputError(source, issues);
  return c.json({ error: `invalid ${source}`, issues }, 400);
}

function addHeaders(reply: Reply, headers: Readonly<Record<string, string>> | undefined): Reply {
  if (headers) for (const [name, value] of Object.entries(headers)) reply.headers.set(name, value);
  return reply;
}

/** Makes a handler for requests whose path has no route. */
function answerUnknownPath(scopes: readonly Scope[]): AnyHandler {
  const throws = needsErrors(scopes);
  return scopes.find((scope) => scope.notFound)?.notFound ?? ((c) => refuse(c, NOT_FOUND, throws));
}

/** Makes a handler for requests whose path only has routes for other methods. */
function answerWrongMethod(byMethod: Routers["byMethod"], scopes: readonly Scope[]): AnyHandler {
  const throws = needsErrors(scopes);
  return (c) => refuse(c, WRONG_METHOD, throws, methodsOf(byMethod, c.req.method, c.req.path));
}

/** The methods that have a route for the path, as the header `allow` lists them. The one asked for has none. */
function methodsOf(byMethod: Routers["byMethod"], asked: string, path: string): string {
  let methods = "";
  for (const [method, router] of byMethod) {
    if (method !== asked && router.has(path)) methods += methods ? `, ${method}` : method;
  }
  return methods;
}

/** Makes a handler that checks the inputs first. */
function checkInputs(schemas: Schemas, handler: AnyHandler, throws: boolean): AnyHandler {
  const sources = (Object.keys(schemas) as InputSource[]).filter((source) => schemas[source]);
  // The body comes last, since it may still be on its way.
  sources.sort((a, b) => Number(a === "json") - Number(b === "json"));
  return sources.reduceRight<AnyHandler>((next, source) => {
    const schema = schemas[source]!;
    const goOn = (c: AnyContext, result: Result<unknown>) => {
      if (result.issues) return refuseInput(c, source, describeIssues(result.issues), throws);
      c.req["~setValid"](source, result.value);
      return next(c);
    };
    const check = (c: AnyContext, value: unknown) => {
      const result = schema["~standard"].validate(value);
      return result instanceof Promise ? result.then((result) => goOn(c, result)) : goOn(c, result);
    };
    return (c) => {
      // Another site's form can send JSON to this one without asking the browser, but not with this type.
      if (source === "json" && !isJson(c.req.header("content-type"))) {
        return refuse(c, WRONG_TYPE, throws);
      }
      const value = readInput(source, c);
      return value instanceof Promise ? value.then((value) => check(c, value)) : check(c, value);
    };
  }, handler);
}

function readInput(source: InputSource, c: AnyContext): MaybePromise<unknown> {
  switch (source) {
    case "param":
      return c.req.params();
    case "query":
      return c.req.queries();
    case "json":
      return c.req["~json"]();
  }
}

/** Prepares once what every request for a path would have to find out again. */
function targetOf(stack: Answering, refusal?: Refusal): Target {
  const [outermost] = stack.layers;
  if (!outermost) return { answer: stack.handler, scopes: stack.scopes, refusal };
  return { answer: (c) => runLayer(0, stack, c), scopes: outermost.scopes, refusal };
}

/** Runs what a path stands for. Errors become replies, unless the promise of a reply fails. */
function answer({ answer, scopes }: Target, c: AnyContext): MaybePromise<Reply> {
  try {
    return answer(c);
  } catch (error) {
    return answerError(error, c, scopes);
  }
}

/** What becomes of a request whose reply isn't there at once. */
class Late<T> implements Outcome<Reply, T> {
  constructor(
    readonly c: AnyContext,
    readonly scopes: readonly Scope[],
    readonly finish: (reply: Reply) => T,
  ) {}

  onError(error: unknown): MaybePromise<Reply> {
    return answerError(error, this.c, this.scopes);
  }

  onExpired(): Reply {
    const { method, path } = this.c.req;
    log.warn("a request took too long", { method, path });
    return this.c.json({ error: "the request took too long" }, 503);
  }
}

/** Runs the middleware from this layer to the innermost, and then the handler. */
function runLayer(index: number, stack: Answering, c: AnyContext): MaybePromise<Reply> {
  const layer = stack.layers[index];
  return layer ? runMiddleware(layer.middleware, index, stack, c) : stack.handler(c);
}

/** Runs what is inside a middleware, for which errors are replies. */
function runInner(index: number, stack: Answering, c: AnyContext): MaybePromise<Reply> {
  const { scopes } = stack.layers[index] ?? stack;
  try {
    const reply = runLayer(index, stack, c);
    return reply instanceof Promise ? reply.catch((error) => answerError(error, c, scopes)) : reply;
  } catch (error) {
    return answerError(error, c, scopes);
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Refuses requests of other sites that would change something. `cors` may have allowed them before this. */
function protect(handler: AnyHandler, throws: boolean): AnyHandler {
  return (c) => {
    if (!c.req["~isFromAllowedSite"] && !isAllowedOrigin(c.req)) {
      return refuse(c, WRONG_SITE, throws);
    }
    return handler(c);
  };
}

function runMiddleware(
  middleware: AnyMiddleware,
  index: number,
  stack: Answering,
  c: AnyContext,
): MaybePromise<Reply> {
  let inner: MaybePromise<Reply> | undefined;
  const reply = middleware(c, () => {
    if (inner) throw new Error("middleware called next() twice");
    inner = runInner(index + 1, stack, c);
    return inner;
  });
  if (reply && reply === inner) return reply as MaybePromise<Reply>;
  return then(reply, (reply) => {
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

/** Answers an error whose class, or one that it extends, has a status. */
function answerByStatus(
  error: unknown,
  c: AnyContext,
  statuses: ReadonlyMap<object, number>,
): Reply | undefined {
  if (statuses.size === 0 || !(error instanceof Error)) return undefined;
  for (let type = Object.getPrototypeOf(error); type; type = Object.getPrototypeOf(type)) {
    const status = statuses.get(type);
    if (status === undefined) continue;
    // Those are the fault of the server, so somebody should hear of them.
    if (status >= 500) log.error("a request failed", { method: c.req.method, path: c.req.path, error });
    return c.json({ error: error.message }, status);
  }
  return undefined;
}

/** What the log has for a request whose client didn't wait for the reply. Proxies such as nginx use it too. */
const CLIENT_GONE = 499;

function answerByDefault(error: unknown, c: AnyContext): Reply {
  if (!(error instanceof HttpError)) {
    if (c.signal.aborted && error === c.signal.reason) {
      // Nobody gets this reply. If the time was up, that is in the log already.
      log.debug("a request was called off", { method: c.req.method, path: c.req.path });
      return c.body(null, CLIENT_GONE);
    }
    log.error("a request failed", { method: c.req.method, path: c.req.path, error });
    // While developing, whoever sees the answer is who needs to know.
    const detail = isDeveloping() && error instanceof Error ? { detail: Bun.inspect(error) } : {};
    return c.json({ error: "internal server error", ...detail }, 500);
  }
  const issues = error instanceof InvalidInputError ? { issues: error.issues } : {};
  return addHeaders(c.json({ error: error.message, ...issues }, error.status), error.headers);
}
