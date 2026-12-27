import { EVENT_STREAM_TYPE } from "./event-reader.ts";
import type { EventStream } from "./events.ts";
import { addSecureHeaders } from "./middleware/secure-headers.ts";

export type ReplyBody = string | Uint8Array | Blob | ReadableStream<Uint8Array> | null;

export const JSON_TYPE = "application/json";
export const TEXT_TYPE = "text/plain; charset=utf-8";
export const HTML_TYPE = "text/html; charset=utf-8";

/** Values that `Headers` accepts and keeps as they are, also on the wire. */
export const PLAIN_VALUE = /^(?:[!-~](?:[ -~]*[!-~])?)?$/;

/** Whether a reply can leave its type for later, since it can't make a `Headers` fail. */
const isPlainType = (type: unknown) =>
  type === undefined ||
  type === JSON_TYPE ||
  type === TEXT_TYPE ||
  type === HTML_TYPE ||
  (typeof type === "string" && PLAIN_VALUE.test(type));

/**
 * Headers as `Headers` would keep them, in a list that costs much less to make and to copy. A class, so that no
 * array from elsewhere passes for one.
 */
export class HeaderList {
  readonly entries: (readonly [name: string, value: string])[];
  /** Whether a reply has it, so that whoever sets another header needs a copy. */
  isShared = false;
  /** Whether a response with the secure headers was made of it, so that `headers` has them too. */
  readonly isSecured: boolean;

  constructor(entries: (readonly [name: string, value: string])[], isSecured = false) {
    this.entries = entries;
    this.isSecured = isSecured;
  }
}

/** Setting them one by one takes less time than giving `Headers` the list. */
export function toHeaders(entries: HeaderList["entries"]): Headers {
  const headers = new Headers();
  for (const [name, value] of entries) headers.set(name, value);
  return headers;
}

type MakeInit = (status: number, contentType: string | undefined) => ResponseInit;

/** Makes each `ResponseInit` once. A `Response` copies the headers, so changing its own leaves these alone. */
function cached(make: MakeInit): MakeInit {
  // By status. The two types that most replies have need no lookup by a string.
  const forJson: (ResponseInit | undefined)[] = [];
  const forText: (ResponseInit | undefined)[] = [];
  const byType = new Map<string | undefined, (ResponseInit | undefined)[]>();
  let count = 0;
  return (status, contentType) => {
    const inits =
      contentType === JSON_TYPE ? forJson : contentType === TEXT_TYPE ? forText : byType.get(contentType);
    let init = inits?.[status];
    if (!init) {
      init = make(status, contentType);
      // Types that a handler makes up shouldn't fill the memory, nor should a status that isn't one.
      if (count < 256 && status >= 100 && status < 600 && Number.isInteger(status)) {
        count++;
        if (inits) inits[status] = init;
        else {
          const added: ResponseInit[] = [];
          added[status] = init;
          byType.set(contentType, added);
        }
      }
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
  // Bun copies the headers of a whole `Response` faster than those of a plain init.
  return new Response(null, { status, headers });
});

/**
 * What a handler answers, whatever carries it. `T` is the body as a client reads it, and exists only in types.
 *
 * Make one with the methods of `Context`.
 */
export class Reply<out T = unknown, out S extends number = number> {
  declare readonly "~body": T;
  readonly #contentType: string | undefined;
  /** A list until something needs a `Headers`. */
  #headers: Headers | HeaderList | undefined;

  constructor(
    readonly status: S,
    readonly body: ReplyBody,
    contentType?: string,
    headers?: Headers,
  ) {
    this.#contentType = contentType;
    // A copy, since what the context sets later is not for this reply.
    // The context may pass its list instead, which the public type doesn't say.
    if ((headers as unknown) instanceof HeaderList) {
      const list = headers as unknown as HeaderList;
      // Any other type is checked now, so that an invalid one fails in the handler, where it can be answered.
      if (isPlainType(contentType)) {
        list.isShared = true;
        this.#headers = list;
      } else this.#headers = this.#withType(toHeaders(list.entries));
    } else if (headers) this.#headers = this.#withType(new Headers(headers));
  }

  /** The headers, which middleware may change. */
  get headers(): Headers {
    const own = this.#headers;
    if (own instanceof Headers) return own;
    const headers = own ? this.#withType(toHeaders(own.entries)) : headersOf(this.#contentType);
    if (own?.isSecured) addSecureHeaders(headers);
    this.#headers = headers;
    return headers;
  }

  #withType(headers: Headers): Headers {
    if (this.#contentType !== undefined && !headers.has("content-type")) {
      headers.set("content-type", this.#contentType);
    }
    return headers;
  }

  /** The names and values of the headers. This takes less time than going through `headers`. */
  headerEntries(): Iterable<readonly [name: string, value: string]> {
    if (this.#headers) return this.headers;
    return this.#contentType === undefined ? [] : [["content-type", this.#contentType]];
  }

  toResponse(): Response {
    return this.#respond(plainInit, this.#headers && this.headers);
  }

  /** @internal The response for HTTP, which also has the headers that all replies should have. */
  "~toSecureResponse"(): Response {
    const own = this.#headers;
    if (!(own instanceof HeaderList)) {
      if (own) addSecureHeaders(own);
      return this.#respond(secureInit, own);
    }
    // Setting them on the finished response spares a `Headers` of their own.
    const response = this.#respond(secureInit, undefined);
    const { headers } = response;
    for (const [name, value] of own.entries) headers.set(name, value);
    this.#headers = new HeaderList(own.entries, true);
    return response;
  }

  #respond(initOf: MakeInit, headers: Headers | undefined): Response {
    const init = headers ? { status: this.status, headers } : initOf(this.status, this.#contentType);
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
