import { type CookieOptions, serializeCookie } from "./cookie.ts";
import { toEventStream } from "./events.ts";
import type { Jsonify } from "./json.ts";
import {
  EventsReply,
  HeaderList,
  HTML_TYPE,
  JSON_TYPE,
  PLAIN_VALUE,
  Reply,
  type ReplyBody,
  TEXT_TYPE,
  toHeaders,
} from "./reply.ts";
import type { RequestReader } from "./request.ts";
import { TimeLimit } from "./time-limit.ts";

export type RedirectStatus = 301 | 302 | 303 | 307 | 308;

/** Names that `Headers` accepts and keeps as they are, also on the wire, as `PLAIN_VALUE` does for values. */
const PLAIN_NAME = /^[a-z0-9-]+$/i;

/** With more headers than this, looking through a list takes longer than what it spares. */
const MAX_LISTED = 3;

/**
 * One request, and the ways to answer it.
 *
 * `Vars` are the values that middleware has set, `Param` the names of the path's parameters, and `Inputs` what
 * the route's schemas have checked.
 */
export class Context<Vars = {}, Param extends string = string, Inputs = {}> {
  /** Lets the compiler tell apart contexts with different variables. It has no value. */
  declare readonly "~vars": Vars;
  readonly req: RequestReader<Param, Inputs>;
  /** Only there once something is set. */
  #vars: Map<PropertyKey, unknown> | undefined;
  /** A list for as long as that is enough. */
  #headers: Headers | HeaderList | undefined;
  #timeLimit: TimeLimit | undefined;

  constructor(req: RequestReader<Param, Inputs>) {
    this.req = req;
  }

  /**
   * Aborts when the client has gone, or when the request takes too long. Moradon's `fetch` and `Threads` go by it
   * already. Pass it on to what else may take a while, so that nothing goes on in vain.
   */
  get signal(): AbortSignal {
    return this["~timeLimit"].signal;
  }

  /** @internal */
  get "~timeLimit"(): TimeLimit {
    this.#timeLimit ??= new TimeLimit(this.req["~source"]);
    return this.#timeLimit;
  }

  /** Keeps a value for the middleware and the handler that run after this. */
  set<K extends keyof Vars>(name: K, value: Vars[K]): void {
    this.#vars ??= new Map();
    this.#vars.set(name, value);
  }

  get<K extends keyof Vars>(name: K): Vars[K] {
    return this.#vars?.get(name) as Vars[K];
  }

  /** Sets a header of the reply that is made after this. `append` keeps other values of the same header. */
  header(name: string, value: string, options: { readonly append?: boolean } = {}): void {
    if (!(this.#headers instanceof Headers) && !options.append) {
      // Everything else, `Headers` has to check or to change.
      if (PLAIN_NAME.test(name) && typeof value === "string" && PLAIN_VALUE.test(value)) {
        if (!this.#headers) this.#headers = new HeaderList([[name, value]]);
        else {
          // What is set now is not for a reply that was made before.
          if (this.#headers.isShared) this.#headers = new HeaderList(this.#headers.entries.slice());
          const list = this.#headers.entries;
          const lower = name.toLowerCase();
          const index = list.findIndex(([other]) => other.toLowerCase() === lower);
          // As in `Headers`, the name stays as it was written first.
          if (index >= 0) list[index] = [list[index]![0], value];
          else if (list.length < MAX_LISTED) list.push([name, value]);
          else this.#asHeaders().set(name, value);
        }
        return;
      }
    }
    const headers = this.#asHeaders();
    if (options.append) headers.append(name, value);
    else headers.set(name, value);
  }

  #asHeaders(): Headers {
    if (!(this.#headers instanceof Headers)) {
      this.#headers = toHeaders(this.#headers?.entries ?? []);
    }
    return this.#headers;
  }

  /** Sets a cookie. Scripts can't read it and other sites can't use it, unless the options say so. */
  setCookie(name: string, value: string, options?: CookieOptions): void {
    this.header("set-cookie", serializeCookie(name, value, options), { append: true });
  }

  /** Deletes a cookie. The path and the domain have to be those that it was set with. */
  deleteCookie(name: string, options?: CookieOptions): void {
    this.setCookie(name, "", { ...options, maxAge: 0 });
  }

  json<const S extends number = 200, T = unknown>(value: T, status?: S): Reply<Jsonify<T>, S> {
    const body = JSON.stringify(value);
    if (body === undefined) throw new TypeError(`a ${typeof value} can't be sent as JSON`);
    return this.#reply(body, status, JSON_TYPE);
  }

  text<const S extends number = 200>(text: string, status?: S): Reply<string, S> {
    return this.#reply(text, status, TEXT_TYPE);
  }

  /** Sends HTML as it is, so any text of a user's in it has to be escaped already. */
  html<const S extends number = 200>(
    html: string | ReadableStream<Uint8Array>,
    status?: S,
  ): Reply<string, S> {
    return this.#reply(html, status, HTML_TYPE);
  }

  /** Sends bytes, a file such as `Bun.file(path)`, a stream, or nothing. */
  body<const S extends number = 200>(body: null, status?: S): Reply<null, S>;
  body<const S extends number = 200>(
    body: Exclude<ReplyBody, string | null>,
    status?: S,
    contentType?: string,
  ): Reply<Uint8Array, S>;
  body(body: Exclude<ReplyBody, string>, status = 200, contentType?: string): Reply<unknown, number> {
    const type = contentType ?? (body instanceof Blob && body.type ? body.type : "application/octet-stream");
    return this.#reply(body, status, body === null ? undefined : type);
  }

  /**
   * Sends each value as soon as it is there, as server-sent events. The source can be `channel.listen(topic)`,
   * or a generator function, whose signal says when the client is gone. An `EventSource` in a browser connects
   * again by itself.
   */
  events<T>(
    source: AsyncIterable<T> | ((signal: AbortSignal) => AsyncIterable<T>),
  ): Reply<AsyncIterable<Jsonify<T>>, 200> {
    const events = toEventStream(typeof source === "function" ? source : () => source);
    const reply = new EventsReply<AsyncIterable<Jsonify<T>>>(events, this.#passedHeaders);
    reply.headers.set("cache-control", "no-cache");
    // Otherwise nginx holds events back.
    reply.headers.set("x-accel-buffering", "no");
    return reply;
  }

  redirect<const S extends RedirectStatus = 302>(location: string, status?: S): Reply<null, S> {
    const reply = this.#reply<null, S>(null, status ?? (302 as S), undefined);
    reply.headers.set("location", location);
    return reply;
  }

  /** @internal */
  get "~headers"(): Headers | undefined {
    return this.#headers && this.#asHeaders();
  }

  /** `Reply` also takes the list, but its public type doesn't say so. */
  get #passedHeaders(): Headers | undefined {
    return this.#headers as Headers | undefined;
  }

  #reply<T, S extends number>(body: ReplyBody, status: S | undefined, contentType?: string): Reply<T, S> {
    return new Reply<T, S>(status ?? (200 as S), body, contentType, this.#passedHeaders);
  }
}
