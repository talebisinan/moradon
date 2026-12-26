import { EVENT_STREAM_TYPE } from "./event-reader.ts";
import type { EventStream } from "./events.ts";
import { addSecureHeaders } from "./middleware/secure-headers.ts";

export type ReplyBody = string | Uint8Array | Blob | ReadableStream<Uint8Array> | null;

export const JSON_TYPE = "application/json";
export const TEXT_TYPE = "text/plain; charset=utf-8";
export const HTML_TYPE = "text/html; charset=utf-8";

type MakeInit = (status: number, contentType: string | undefined) => ResponseInit;

/** Makes each `ResponseInit` once. A `Response` copies the headers, so changing its own leaves these alone. */
function cached(make: MakeInit): MakeInit {
  const inits = new Map<string, ResponseInit>();
  return (status, contentType) => {
    const key = `${status} ${contentType}`;
    let init = inits.get(key);
    if (!init) {
      init = make(status, contentType);
      // Types that a handler makes up shouldn't fill the memory.
      if (inits.size < 256) inits.set(key, init);
    }
    return init;
  };
}

const headersOf = (contentType: string | undefined) =>
  new Headers(contentType === undefined ? {} : { "content-type": contentType });

/** For replies that only have a type, which spares most replies a `Headers`. */
const plainInit = cached((status, contentType) =>
  contentType === undefined ? { status } : { status, headers: { "content-type": contentType } },
);

/** The same with the headers that every reply over HTTP has. */
const secureInit = cached((status, contentType) => {
  const headers = headersOf(contentType);
  addSecureHeaders(headers);
  return { status, headers };
});

/**
 * What a handler answers, whatever carries it. `T` is the body as a client reads it, and exists only in types.
 *
 * Make one with the methods of `Context`.
 */
export class Reply<out T = unknown, out S extends number = number> {
  declare readonly "~body": T;
  readonly #contentType: string | undefined;
  #headers: Headers | undefined;

  constructor(
    readonly status: S,
    readonly body: ReplyBody,
    contentType?: string,
    headers?: Headers,
  ) {
    this.#contentType = contentType;
    if (headers) {
      this.#headers = new Headers(headers);
      if (contentType !== undefined && !headers.has("content-type")) {
        this.#headers.set("content-type", contentType);
      }
    }
  }

  /** The headers, which middleware may change. */
  get headers(): Headers {
    this.#headers ??= headersOf(this.#contentType);
    return this.#headers;
  }

  /** The names and values of the headers. This takes less time than going through `headers`. */
  headerEntries(): Iterable<readonly [name: string, value: string]> {
    if (this.#headers) return this.#headers;
    return this.#contentType === undefined ? [] : [["content-type", this.#contentType]];
  }

  toResponse(): Response {
    return this.#respond(plainInit);
  }

  /** @internal The response for HTTP, which also has the headers that all replies should have. */
  "~toSecureResponse"(): Response {
    if (this.#headers) addSecureHeaders(this.#headers);
    return this.#respond(secureInit);
  }

  #respond(initOf: MakeInit): Response {
    const init = this.#headers
      ? { status: this.status, headers: this.#headers }
      : initOf(this.status, this.#contentType);
    return new Response(this.body as ConstructorParameters<typeof Response>[0], init);
  }
}

/** A reply that goes on for as long as there are events and someone listens. */
export class EventsReply<out T = unknown> extends Reply<T, 200> {
  constructor(
    readonly events: EventStream,
    headers: Headers | undefined,
  ) {
    super(200, events.stream, EVENT_STREAM_TYPE, headers);
  }
}
