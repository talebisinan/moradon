import { type ListenOptions, type Server, type Service, serve, TransportError } from "shm-transport";
import { type AnyApp, DEFAULT_REQUEST_SECONDS } from "../app.ts";
import { log } from "../log.ts";
import type { MaybePromise } from "../maybe-promise.ts";
import { EventsReply, type Reply } from "../reply.ts";
import type { RequestSource } from "../request.ts";
import {
  type MessageBody,
  type RequestMessage,
  readRequest,
  writeResponse,
  writeTurnedAway,
} from "./envelope.ts";

/** How long clients have to notice that the server wants to stop, which they do with their next request. */
const HAND_OVER_MS = 500;
const CHECK_MS = 5;

/** An app that is served over shared memory. */
export class ShmServer implements AsyncDisposable {
  readonly #server: Server;
  readonly #service: AppService;

  private constructor(server: Server, service: AppService) {
    this.#server = server;
    this.#service = service;
  }

  /** @internal */
  static async start(app: AnyApp, options: ListenOptions, requestMs?: number): Promise<ShmServer> {
    const service = new AppService(app, requestMs);
    return new ShmServer(await serve({ ...options, ...service.toService() }), service);
  }

  /** How many clients are connected. */
  get clients(): number {
    return this.#server.clients;
  }

  /**
   * Lets nobody new in, answers what is under way, and has clients take their next requests elsewhere. Those
   * requests aren't lost, since `shm` sends them again to whoever listens at the path then.
   */
  async stop(): Promise<void> {
    this.#server.stopAccepting();
    this.#service.isStopping = true;
    const end = performance.now() + HAND_OVER_MS;
    while (this.#service.underWay > 0 || (this.clients > 0 && performance.now() < end)) {
      await Bun.sleep(CHECK_MS);
    }
    this.force();
  }

  /** Stops now. Requests that are under way fail. */
  force(): void {
    this.#server.stop();
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.stop();
  }
}

/** Answers requests from other processes or containers on this machine, on this thread's event loop. */
export function serveShm(app: AnyApp, options: ListenOptions): Promise<ShmServer> {
  return ShmServer.start(app, options);
}

/** The app as a service of `shm-transport`, such as for its `serveOnThreads`. */
export function shmService(app: AnyApp): Service {
  return new AppService(app).toService();
}

/** Answers messages with an app. */
class AppService {
  /** Whether to turn requests away, so that they go elsewhere. */
  isStopping = false;
  readonly #app: AnyApp;
  readonly #requestMs: number;
  #underWay = 0;

  constructor(app: AnyApp, requestMs = DEFAULT_REQUEST_SECONDS * 1000) {
    this.#app = app;
    this.#requestMs = requestMs;
  }

  /** How many requests aren't answered yet. */
  get underWay(): number {
    return this.#underWay;
  }

  toService(): Service {
    return {
      // Reading a request copies what it needs, before anything can be awaited.
      borrowRequests: true,
      handler: (bytes) => (this.isStopping ? writeTurnedAway() : this.#handle(bytes)),
      error: answerError,
    };
  }

  #handle(bytes: Uint8Array): MaybePromise<Uint8Array> {
    let request: ReturnType<typeof readRequest>;
    try {
      request = readRequest(bytes);
    } catch (error) {
      return failure(400, `bad message: ${(error as Error).message}`);
    }
    const reply = this.#app["~handle"](new MessageRequestSource(request), this.#requestMs);
    const isHead = request.method === "HEAD";
    if (!(reply instanceof Promise)) {
      const body = isHead ? null : readReplyBody(reply);
      if (!(body instanceof Promise)) return encode(reply, body);
    }
    return this.#handleLater(reply, isHead);
  }

  async #handleLater(reply: MaybePromise<Reply>, isHead: boolean): Promise<Uint8Array> {
    this.#underWay++;
    try {
      const done = await reply;
      const body = isHead ? null : await readReplyBody(done);
      // Another response may be written before the transport takes this one.
      return encode(done, body).slice();
    } finally {
      this.#underWay--;
    }
  }
}

function answerError(error: unknown): Uint8Array {
  if (error instanceof StreamRefused) return failure(501, error.message);
  log.error("a request over shared memory failed", { error });
  const isTooLarge = error instanceof TransportError && error.code === "MESSAGE_TOO_LARGE";
  return failure(500, isTooLarge ? "the reply is too large for shared memory" : "internal server error");
}

function encode(reply: Reply, body: MessageBody): Uint8Array {
  return writeResponse({ status: reply.status, headers: reply.headerEntries(), body });
}

function readReplyBody(reply: Reply): MaybePromise<MessageBody> {
  const { body } = reply;
  if (body === null || typeof body === "string" || body instanceof Uint8Array) return body;
  if (reply instanceof EventsReply) {
    reply.events.end();
    throw new StreamRefused();
  }
  return new Response(body).bytes();
}

function failure(status: number, error: string): Uint8Array {
  const headers = [["content-type", "application/json"]] as const;
  return writeResponse({ status, headers, body: JSON.stringify({ error }) });
}

/** A reply that sends events for as long as someone listens, while a message is sent as a whole. */
class StreamRefused extends Error {
  constructor() {
    super("events can't be sent over shared memory");
  }
}

/** A request that arrived by shared memory. */
class MessageRequestSource implements RequestSource {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly #entries: readonly (readonly [string, string])[];
  readonly #body: MessageBody;
  #headers: Headers | undefined;

  constructor({ method, target, headers, body }: RequestMessage & { readonly headers: [string, string][] }) {
    const mark = target.indexOf("?");
    this.method = method;
    this.path = mark < 0 ? target : target.slice(0, mark);
    this.search = mark < 0 ? "" : target.slice(mark + 1);
    this.#entries = headers;
    this.#body = body;
  }

  get headers(): Headers {
    this.#headers ??= new Headers(this.#entries as [string, string][]);
    return this.#headers;
  }

  header(name: string): string | undefined {
    const lowerCase = name.toLowerCase();
    // The client sends each name once, in lower case.
    return this.#entries.find(([name]) => name === lowerCase)?.[1];
  }

  readBody(): string | Uint8Array {
    return this.#body ?? "";
  }
}
