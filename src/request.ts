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
  /** The hosts that proxies were asked for, if there are proxies to trust. */
  readonly forwardedHosts?: readonly string[] | undefined;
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
function pathStart(url: string): number {
  // Nearly every address starts with `http://` or `https://`, which a look at a few characters tells.
  if (url.charCodeAt(0) === 104 && url.charCodeAt(3) === 112 && url.charCodeAt(6) === 47) {
    if (url.charCodeAt(4) === 58 && url.charCodeAt(5) === 47) return url.indexOf("/", 7);
    if (url.charCodeAt(5) === 58 && url.charCodeAt(7) === 47) return url.indexOf("/", 8);
  }
  return url.startsWith("/") ? 0 : url.indexOf("/", url.indexOf("://") + 3);
}

/** The path of a request, without the query, which may have secrets such as the token of a link in an email. */
export const pathOf = ({ url }: Request) => url.slice(pathStart(url)).replace(/[?#].*$/s, "");

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The request, for handlers and middleware. The body can be read any number of times. */
export class RequestReader<Param extends string = string, Inputs = {}> {
  readonly #source: RequestSource;
  readonly #names: readonly string[];
  readonly #values: readonly string[];
  /** Only there once a schema has checked something. */
  #valid: Partial<Record<InputSource, unknown>> | undefined;
  #query: Query | undefined;
  #params: URLSearchParams | undefined;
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
    const names = this.#names;
    const params: Record<string, string> = {};
    for (let i = 0; i < names.length; i++) setOwn(params, names[i]!, decode(this.#values[i]!));
    return params as Record<Param, string>;
  }

  /** The first value of this key. */
  query(key: string): string | undefined {
    // Parsing all of the query takes much longer. A key that every object has is answered by the object.
    // So is a key that isn't a string, which only plain JavaScript can pass.
    if (this.#query || typeof key !== "string" || key in Object.prototype) {
      const value = this.queries()[key];
      return typeof value === "object" ? value[0] : value;
    }
    const source = this.#source;
    const found =
      source instanceof HttpRequestSource ? source.firstValue(key) : firstValue(source.search, key);
    if (found !== null) return found;
    // `URLSearchParams` would mend a broken character in the key, and so find what the object doesn't have.
    if (!key.isWellFormed()) return this.queries()[key] as string | undefined;
    this.#params ??= new URLSearchParams(source.search);
    return this.#params.get(key) ?? undefined;
  }

  queries(): Query {
    this.#query ??= parseQuery(this.#source.search);
    return this.#query;
  }

  /** What the route's schema made of an input. The handler also gets it as its second argument. */
  valid<K extends keyof Inputs & InputSource>(source: K): Inputs[K] {
    return this.#valid?.[source] as Inputs[K];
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

  /** @internal All that schemas have checked. */
  get "~inputs"(): Partial<Record<InputSource, unknown>> {
    this.#valid ??= {};
    return this.#valid;
  }

  /** @internal */
  "~setValid"(source: InputSource, value: unknown): void {
    this.#valid ??= {};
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

/** What a query has if it can't be read as it is: encoded characters, or a `?` that `URLSearchParams` drops. */
const NEEDS_PARSER = /^\?|[%+]|[^\0-\x7f]/;

/**
 * The first value of a key in the query that is in `text` between `start` and `end`, or null if only a parser can
 * tell. What comes after the value doesn't matter.
 */
function firstValue(text: string, key: string, start = 0, end = text.length): string | undefined | null {
  if (start < end && text.charCodeAt(start) === 63) return null;
  const { length } = key;
  while (start < end) {
    let equals = -1;
    let i = start;
    for (; i < end; i++) {
      const code = text.charCodeAt(i);
      if (code === 38) break;
      if (code === 61) {
        if (equals < 0) equals = i;
      } else if (code === 37 || code === 43 || code > 127) return null;
    }
    // An empty part is no key, not even the empty one.
    if (i > start && (equals < 0 ? i : equals) - start === length && text.startsWith(key, start)) {
      return equals < 0 ? "" : text.slice(equals + 1, i);
    }
    start = i + 1;
  }
  return undefined;
}

/** The keys and values of a query that needs no parser. */
function plainEntries(search: string): [string, string][] {
  const entries: [string, string][] = [];
  for (const part of search.split("&")) {
    if (!part) continue;
    const equals = part.indexOf("=");
    entries.push(equals < 0 ? [part, ""] : [part.slice(0, equals), part.slice(equals + 1)]);
  }
  return entries;
}

/** Like assigning, which would not make a property of `__proto__`. */
function setOwn<T>(object: Record<string, T>, key: string, value: T): void {
  if (key !== "__proto__") object[key] = value;
  else Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
}

function parseQuery(search: string): Query {
  const query: Query = {};
  if (!search) return query;
  for (const [key, value] of NEEDS_PARSER.test(search) ? new URLSearchParams(search) : plainEntries(search)) {
    const previous = Object.hasOwn(query, key) ? query[key] : undefined;
    if (Array.isArray(previous)) previous.push(value);
    else setOwn(query, key, previous === undefined ? value : [previous, value]);
  }
  return query;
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
  /** The address, and where the path in it starts and ends, so that finding a route needs no copy of the path. */
  readonly url: string;
  readonly start: number;
  readonly end: number;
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
    this.url = url;
    this.start = start;
    this.end = mark >= 0 && mark < end ? mark : end;
  }

  get path(): string {
    return this.url.slice(this.start, this.end);
  }

  get search(): string {
    const { url, end } = this;
    if (url.charCodeAt(end) !== 63) return "";
    const hash = url.indexOf("#", end);
    return url.slice(end + 1, hash < 0 ? url.length : hash);
  }

  /** @see firstValue */
  firstValue(key: string): string | undefined | null {
    const { url, end } = this;
    if (url.charCodeAt(end) !== 63) return undefined;
    const hash = url.indexOf("#", end);
    return firstValue(url, key, end + 1, hash < 0 ? url.length : hash);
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

  get forwardedHosts(): readonly string[] | undefined {
    if (this.#proxies === 0) return undefined;
    return this.header("x-forwarded-host")
      ?.split(",")
      .map((host) => host.trim().toLowerCase());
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
