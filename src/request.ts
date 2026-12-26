import { HttpError } from "./errors.ts";
import { log } from "./log.ts";
import { type MaybePromise, then } from "./maybe-promise.ts";
import type { InputSource } from "./schema.ts";

/** A request as something that carries it knows it. HTTP and shared memory each have one. */
export interface RequestSource {
  readonly method: string;
  /** Percent-encoded, and without the query. */
  readonly path: string;
  /** What comes after the `?`. */
  readonly search: string;
  readonly headers: Headers;
  header(name: string): string | undefined;
  /** The host and port that the client asked for. */
  readonly host?: string | undefined;
  /** The address of the client. */
  readonly ip?: string | undefined;
  /** Whether this can become a socket. */
  readonly canUpgrade?: boolean;
  /** Aborts once the client has gone. */
  readonly signal?: AbortSignal;
  /** Keeps the connection open for a request that may take this long. */
  allowTime?(milliseconds: number): void;
  /** Gives the body. This is called once at most. */
  readBody(): MaybePromise<string | Uint8Array>;
}

/** A value of the query, or a list if its key is there several times. */
export type Query = Record<string, string | string[]>;

/** Finds the path in the address of a request. That has no host if the client didn't name one, as HTTP/1.0 allows. */
const pathStart = (url: string) => (url.startsWith("/") ? 0 : url.indexOf("/", url.indexOf("://") + 3));

/** The path of a request, without the query, which may have secrets such as the token of a link in an email. */
export const pathOf = ({ url }: Request) => url.slice(pathStart(url)).replace(/[?#].*$/s, "");

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The request, for handlers and middleware. The body can be read any number of times. */
export class RequestReader<Param extends string = string, Inputs = {}> {
  readonly #source: RequestSource;
  readonly #names: readonly string[];
  readonly #values: readonly string[];
  readonly #valid: Partial<Record<InputSource, unknown>> = {};
  #query: Query | undefined;
  #cookies: Bun.CookieMap | undefined;
  #body: MaybePromise<string | Uint8Array> | undefined;

  constructor(source: RequestSource, names: readonly string[], values: readonly string[]) {
    this.#source = source;
    this.#names = names;
    this.#values = values;
  }

  get method(): string {
    return this.#source.method;
  }

  get path(): string {
    return this.#source.path;
  }

  get headers(): Headers {
    return this.#source.headers;
  }

  header(name: string): string | undefined {
    return this.#source.header(name);
  }

  /** The host and port that the client asked for, such as `example.com`. */
  get host(): string | undefined {
    return this.#source.host;
  }

  /** The address of the client. If there are proxies in front, `serve` has to know with `proxies`. Not for shared memory. */
  get ip(): string | undefined {
    return this.#source.ip;
  }

  cookie(name: string): string | undefined {
    this.#cookies ??= new Bun.CookieMap(this.header("cookie") ?? "");
    return this.#cookies.get(name) ?? undefined;
  }

  /** What a parameter of the route's path stands for. */
  param(name: Param): string {
    const index = this.#names.indexOf(name);
    if (index < 0) throw new TypeError(`the route has no parameter "${name}"`);
    return decode(this.#values[index]!);
  }

  params(): Record<Param, string> {
    return Object.fromEntries(this.#names.map((name, i) => [name, decode(this.#values[i]!)])) as Record<
      Param,
      string
    >;
  }

  /** The first value of this key. */
  query(key: string): string | undefined {
    const value = this.queries()[key];
    return typeof value === "object" ? value[0] : value;
  }

  queries(): Query {
    this.#query ??= parseQuery(this.#source.search);
    return this.#query;
  }

  /** What the route's schema made of an input. */
  valid<K extends keyof Inputs & InputSource>(source: K): Inputs[K] {
    return this.#valid[source] as Inputs[K];
  }

  async bytes(): Promise<Uint8Array> {
    const body = await this.#readBody();
    return typeof body === "string" ? encoder.encode(body) : body;
  }

  async text(): Promise<string> {
    return this["~text"]();
  }

  /** The body's JSON, which nothing has checked. Prefer a schema and `valid("json")`. */
  async json(): Promise<unknown> {
    return this["~json"]();
  }

  /** The fields and files of an HTML form. */
  async formData(): ReturnType<Response["formData"]> {
    const type = this.header("content-type") ?? "";
    try {
      const body = (await this.#readBody()) as ConstructorParameters<typeof Response>[0];
      return await new Response(body, { headers: { "content-type": type } }).formData();
    } catch (cause) {
      throw new HttpError(400, "the body is no form", { cause });
    }
  }

  /** @internal Whether the request may change something though it comes from another site. */
  "~isFromAllowedSite" = false;

  /** @internal */
  get "~source"(): RequestSource {
    return this.#source;
  }

  /** @internal */
  get "~canUpgrade"(): boolean {
    return this.#source.canUpgrade ?? false;
  }

  /** @internal */
  "~text"(): MaybePromise<string> {
    return then(this.#readBody(), (body) => (typeof body === "string" ? body : decoder.decode(body)));
  }

  /** @internal */
  "~json"(): MaybePromise<unknown> {
    return then(this["~text"](), (text) => {
      try {
        return JSON.parse(text);
      } catch (cause) {
        throw new HttpError(400, "the body is no JSON", { cause });
      }
    });
  }

  /** @internal */
  "~setValid"(source: InputSource, value: unknown): void {
    this.#valid[source] = value;
  }

  #readBody(): MaybePromise<string | Uint8Array> {
    this.#body ??= this.#source.readBody();
    return this.#body;
  }
}

function decode(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch (cause) {
    throw new HttpError(400, "the path is badly encoded", { cause });
  }
}

function parseQuery(search: string): Query {
  if (!search) return {};
  const query = new Map<string, string | string[]>();
  for (const [key, value] of new URLSearchParams(search)) {
    const previous = query.get(key);
    if (previous === undefined) query.set(key, value);
    else if (typeof previous === "string") query.set(key, [previous, value]);
    else previous.push(value);
  }
  // This also makes a property of a key such as `__proto__`.
  return Object.fromEntries(query);
}

/** How much longer than a request may take Bun keeps its connection, and the most that Bun allows. */
export const EXTRA_IDLE_SECONDS = 15;
export const MAX_IDLE_SECONDS = 255;

let hasWarned = false;

/** All clients would count as one, which the app's author should hear about before the users do. */
function warnOfProxy(): void {
  if (hasWarned) return;
  hasWarned = true;
  log.warn("requests say that they came through a proxy. If they do, tell serve with { proxies: 1 }");
}

/** A request that arrived by HTTP. */
export class HttpRequestSource implements RequestSource {
  readonly path: string;
  readonly search: string;
  readonly #request: Request;
  readonly #server: Bun.Server<unknown> | undefined;
  readonly #proxies: number;

  constructor(request: Request, server?: Bun.Server<unknown>, proxies = 0) {
    this.#request = request;
    this.#server = server;
    this.#proxies = proxies;
    // A full parse of the URL would take longer than the rest of the framework.
    const { url } = request;
    const start = pathStart(url);
    const mark = url.indexOf("?", start);
    const hash = url.indexOf("#", start);
    const end = hash < 0 ? url.length : hash;
    const hasQuery = mark >= 0 && mark < end;
    this.path = url.slice(start, hasQuery ? mark : end);
    this.search = hasQuery ? url.slice(mark + 1, end) : "";
  }

  get method(): string {
    return this.#request.method;
  }

  get headers(): Headers {
    return this.#request.headers;
  }

  get host(): string | undefined {
    const { url } = this.#request;
    return this.header("host") ?? (URL.canParse(url) ? new URL(url).host : undefined);
  }

  get ip(): string | undefined {
    const address = this.#server?.requestIP(this.#request)?.address;
    const forwardedFor = this.header("x-forwarded-for");
    if (forwardedFor === undefined) return address;
    if (this.#proxies === 0) {
      warnOfProxy();
      return address;
    }
    // Each proxy adds the address that it sees at the end. What comes before those, the client made up.
    return forwardedFor.split(",").at(-this.#proxies)?.trim() || address;
  }

  get canUpgrade(): boolean {
    return this.#server !== undefined;
  }

  get signal(): AbortSignal {
    return this.#request.signal;
  }

  allowTime(milliseconds: number): void {
    const seconds = Math.ceil(milliseconds / 1000) + EXTRA_IDLE_SECONDS;
    this.#server?.timeout(this.#request, milliseconds === 0 || seconds > MAX_IDLE_SECONDS ? 0 : seconds);
  }

  header(name: string): string | undefined {
    return this.#request.headers.get(name) ?? undefined;
  }

  readBody(): Promise<Uint8Array> {
    return this.#request.bytes();
  }
}
