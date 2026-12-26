/** A client that knows an app's routes from its type, so nothing has to be generated or shared at run time. */
import type { Endpoint, Messages, Method, Mountable, Routes } from "./app.ts";
import { ClientSocket } from "./client-socket.ts";
import { isEventStream, readEventStream } from "./event-reader.ts";
import { isJson, type Jsonify } from "./json.ts";
import type { ParamsOf } from "./path.ts";
import type { Reply } from "./reply.ts";
import { withTimeout } from "./timeout.ts";

export { ClientSocket, type SocketClosed } from "./client-socket.ts";
export { CallTimeoutError } from "./timeout.ts";

const DEFAULT_TIMEOUT_MS = 30_000;

export interface ServiceRequest {
  readonly method: Method;
  /** The path, with the query if there is one. */
  readonly target: string;
  readonly headers: [name: string, value: string][];
  readonly body: string | null;
  /** How long to wait for the response. 0 waits forever. */
  readonly timeoutMs: number;
}

export interface ServiceResponse {
  readonly status: number;
  readonly headers: Headers | [name: string, value: string][];
  readonly body: string | Uint8Array | AsyncIterable<unknown> | null;
}

/** Something that carries requests to an app, such as `http` or `shm`. */
export interface Connection {
  send(request: ServiceRequest): Promise<ServiceResponse>;
  /** Opens a socket, if this can. */
  openSocket?(target: string, headers: [name: string, value: string][]): WebSocket;
}

type SuccessStatus = 200 | 201 | 202 | 203 | 204 | 205 | 206;

/** Statuses that a route may answer with though its handler doesn't, such as for an invalid input. */
type FailureStatus =
  | (301 | 302 | 303 | 304 | 307 | 308)
  | (400 | 401 | 402 | 403 | 404 | 405 | 406 | 408 | 409 | 410 | 411 | 412 | 413 | 414 | 415)
  | (422 | 423 | 424 | 425 | 426 | 428 | 429 | 431 | 451)
  | (500 | 501 | 502 | 503 | 504 | 505);

interface Answer<IsOk extends boolean, Status extends number, Body> {
  /** Whether the status is from 200 to 299. */
  readonly ok: IsOk;
  readonly status: Status;
  /**
   * The body: a value for JSON, a string for text, a `for await` loop's values for events, bytes for other
   * types, and null if there is none.
   */
  readonly body: Body;
  readonly headers: Headers;
}

type AnswerOf<R> =
  R extends Reply<infer Body, infer Status>
    ? Answer<Status extends SuccessStatus ? true : false, Status, Body>
    : never;

type StatusOf<R> = R extends Reply<unknown, infer Status> ? Status : never;

/** What a route answers. Checking `ok` or `status` narrows the type of `body`. */
export type AnswerTo<R> = AnswerOf<R> | Answer<false, Exclude<FailureStatus, StatusOf<R>>, unknown>;

type PathsOf<R extends Routes, M extends Method> = keyof R extends infer K
  ? K extends `${M} ${infer P}`
    ? P
    : never
  : never;

type SocketPathsOf<R extends Routes> = keyof R extends infer K
  ? K extends `WS ${infer P}`
    ? P
    : never
  : never;

type ParamInput<P extends string, Inputs> = Inputs extends { param: infer Param }
  ? { readonly param: Param }
  : [ParamsOf<P>] extends [never]
    ? {}
    : { readonly param: Readonly<Record<ParamsOf<P>, string | number>> };

type QueryInput<Inputs> = Inputs extends { query: infer Q }
  ? {} extends Q
    ? { readonly query?: Q }
    : { readonly query: Q }
  : { readonly query?: Readonly<Record<string, unknown>> };

type JsonInput<Inputs> = Inputs extends { json: infer J } ? { readonly json: J } : {};

type InputTo<P extends string, Inputs> = ParamInput<P, Inputs> &
  QueryInput<Inputs> &
  JsonInput<Inputs> & {
    readonly headers?: Readonly<Record<string, string>>;
    /** How long to wait for the answer, instead of the client's own `timeoutMs`. */
    readonly timeoutMs?: number;
  };

/** Lets a call leave out an input that has nothing it needs. */
type InputArguments<Input> = {} extends Input ? [input?: Input] : [input: Input];

type Send<R extends Routes, M extends Method> = <P extends PathsOf<R, M>>(
  path: P,
  ...input: R[`${M} ${P}`] extends Endpoint<infer Inputs> ? InputArguments<InputTo<P, Inputs>> : never
) => Promise<AnswerTo<R[`${M} ${P}`]["reply"]>>;

type OpenSocket<R extends Routes> = <P extends SocketPathsOf<R>>(
  path: P,
  ...input: InputArguments<
    ParamInput<P, {}> & QueryInput<{}> & { headers?: Readonly<Record<string, string>> }
  >
) => R[`WS ${P}`] extends Endpoint<Messages<infer ToServer, infer ToClient>>
  ? ClientSocket<Jsonify<ToClient>, ToServer>
  : never;

/** Each method takes a route's path as it is in the app, and the inputs apart: `get("/users/:id", { param })`. */
export interface AppClient<R extends Routes> {
  readonly get: Send<R, "GET">;
  readonly post: Send<R, "POST">;
  readonly put: Send<R, "PUT">;
  readonly patch: Send<R, "PATCH">;
  readonly delete: Send<R, "DELETE">;
  /** Opens a socket, which stays connected until it is closed. */
  readonly ws: OpenSocket<R>;
}

export interface AppClientOptions {
  /** Headers for each request, or a function that gives them, such as for a token that changes. */
  readonly headers?: Readonly<Record<string, string>> | (() => Readonly<Record<string, string>>);
  /** How long to wait for an answer, 30 seconds by default. 0 waits forever. */
  readonly timeoutMs?: number;
}

interface AnyInput {
  readonly param?: Readonly<Record<string, unknown>>;
  readonly query?: Readonly<Record<string, unknown>>;
  readonly json?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

/** Makes a client for an app, such as `client<typeof app>(http("https://example.com"))`. */
export function client<A extends Mountable<never, Routes>>(
  connection: Connection,
  options: AppClientOptions = {},
): AppClient<A["~routes"]> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const commonHeaders = () => (typeof options.headers === "function" ? options.headers() : options.headers);
  const targetOf = (path: string, input: AnyInput) => fillPath(path, input.param) + formatQuery(input.query);
  const sender =
    (method: Method) =>
    async (path: string, input: AnyInput = {}): Promise<Answer<boolean, number, unknown>> => {
      const response = await connection.send({
        method,
        target: targetOf(path, input),
        headers: collectHeaders(input, commonHeaders()),
        body: input.json === undefined ? null : JSON.stringify(input.json),
        timeoutMs: input.timeoutMs ?? timeoutMs,
      });
      return new ReceivedAnswer(response);
    };
  const methods = {
    get: sender("GET"),
    post: sender("POST"),
    put: sender("PUT"),
    patch: sender("PATCH"),
    delete: sender("DELETE"),
    ws: (path: string, input: AnyInput = {}) => {
      if (!connection.openSocket) throw new TypeError("this connection can't open sockets, only HTTP can");
      const target = targetOf(path, input);
      return new ClientSocket(() => connection.openSocket!(target, collectHeaders(input, commonHeaders())));
    },
  };
  return methods as unknown as AppClient<A["~routes"]>;
}

class ReceivedAnswer implements Answer<boolean, number, unknown> {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
  #headers: Headers | [string, string][];

  constructor({ status, headers, body }: ServiceResponse) {
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.#headers = headers;
    const type = Array.isArray(headers)
      ? headers.find(([name]) => name === "content-type")?.[1]
      : headers.get("content-type");
    this.body = typeof body === "string" && isJson(type) ? JSON.parse(body) : body;
  }

  get headers(): Headers {
    if (Array.isArray(this.#headers)) this.#headers = new Headers(this.#headers);
    return this.#headers;
  }
}

/** Reaches an app by HTTP. Pass an app's own `fetch` to call it directly, without a server or sockets. */
export function http(
  origin: string,
  fetch: (request: Request) => Response | Promise<Response> = globalThis.fetch,
): Connection {
  const base = origin.replace(/\/$/, "");
  return {
    send({ method, target, headers, body, timeoutMs }) {
      const abort = new AbortController();
      const send = async () => {
        const request = new Request(base + target, { method, headers, body, signal: abort.signal });
        const response = await fetch(request);
        return { status: response.status, headers: response.headers, body: await readBody(response) };
      };
      return withTimeout(send(), timeoutMs, () => abort.abort());
    },
    ...(fetch === globalThis.fetch && {
      openSocket: (target, headers) => openSocket(base.replace(/^http/, "ws") + target, headers),
    }),
  };
}

function openSocket(url: string, headers: [string, string][]): WebSocket {
  if (headers.length === 0) return new WebSocket(url);
  if (typeof Bun === "undefined") {
    throw new TypeError("browsers can't open a socket with headers, so use a cookie or the query");
  }
  // Only Bun's type of this has headers, and a program's settings decide which type it gets.
  return new WebSocket(url, { headers: Object.fromEntries(headers) } as never);
}

async function readBody(response: Response): Promise<ServiceResponse["body"]> {
  const type = response.headers.get("content-type");
  if (!type) return null;
  if (isEventStream(type) && response.body) return readEventStream(response.body);
  return isJson(type) || type.startsWith("text/") ? response.text() : response.bytes();
}

function fillPath(path: string, param: AnyInput["param"] = {}): string {
  if (!path.includes(":") && !path.endsWith("*")) return encodeURI(path);
  const segments = path.split("/").map((segment) => {
    if (segment === "*") return String(param["*"]).split("/").map(encodeURIComponent).join("/");
    if (!segment.startsWith(":")) return encodeURI(segment);
    const value = String(param[segment.slice(1)]);
    // These would name another path, and an empty one no route.
    if (value === "" || value === "." || value === "..") {
      throw new TypeError(`"${value}" can't stand for "${segment}" in a path`);
    }
    return encodeURIComponent(value);
  });
  return segments.join("/");
}

function formatQuery(query: AnyInput["query"]): string {
  if (!query) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) search.append(key, String(item));
  }
  const text = search.toString();
  return text && `?${text}`;
}

function collectHeaders(input: AnyInput, common: AnyInput["headers"]): [string, string][] {
  const hasBody = input.json !== undefined;
  if (!common && !input.headers) return hasBody ? [["content-type", "application/json"]] : [];
  const headers = new Headers(common);
  if (hasBody) headers.set("content-type", "application/json");
  for (const [name, value] of Object.entries(input.headers ?? {})) headers.set(name, value);
  return [...headers];
}
