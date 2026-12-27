import type { Channel, Subscriber } from "./channel.ts";
import type { Context } from "./context.ts";
import { withHome } from "./current.ts";
import { HttpError } from "./errors.ts";
import type { Home } from "./home.ts";
import { log } from "./log.ts";
import { type MaybePromise, then } from "./maybe-promise.ts";
import { isAllowedOrigin, type Origins } from "./origin.ts";
import { Reply } from "./reply.ts";
import { type Schema, validate } from "./schema.ts";

const MAX_MESSAGE_BYTES = 2 ** 20;

/** The codes that a socket closes with, by https://www.rfc-editor.org/rfc/rfc6455#section-7.4. */
export const CloseCode = { Normal: 1000, Refused: 1008, Failed: 1011, TryAgain: 1012 } as const;

export interface SocketOptions {
  /** Checks each message that arrives. */
  readonly receive?: Schema;
  /** Gives the type of the messages that the server sends. It is only for types, and checks nothing. */
  readonly send?: Schema;
  /** The other sites whose pages may connect. By default there are none. */
  readonly origins?: Origins;
}

/** What to do when something happens to a socket. Messages are JSON. */
export interface SocketEvents<In = unknown, Out = unknown> {
  open?(socket: Socket<Out>): MaybePromise<void>;
  /** If this is async, it may run for the next message before it is done with this one. */
  message?(socket: Socket<Out>, message: In): MaybePromise<void>;
  /** Gets messages that are bytes rather than text. */
  binary?(socket: Socket<Out>, bytes: Uint8Array): MaybePromise<void>;
  /** The socket has left its channels by then. */
  close?(socket: Socket<Out>, code: number, reason: string): MaybePromise<void>;
  /**
   * Gets the errors of the others, and an `HttpError` for a message that is invalid. Without this the socket
   * closes, and unexpected errors are printed.
   */
  error?(socket: Socket<Out>, error: unknown): MaybePromise<void>;
}

/** One client's connection. */
export class Socket<Out = unknown> implements Subscriber {
  /** Bun's own socket, for what this has no method for. */
  readonly raw: Bun.ServerWebSocket<SocketState>;
  readonly #joined = new Map<Channel<any>, Set<string>>();

  /** @internal */
  constructor(raw: Bun.ServerWebSocket<SocketState>) {
    this.raw = raw;
  }

  /** Sends a message, unless the socket has closed. */
  send(message: Out): void {
    this.raw.sendText(JSON.stringify(message));
  }

  sendBytes(bytes: Uint8Array): void {
    this.raw.sendBinary(bytes);
  }

  /** Sends on what is published to the topic, until this leaves or closes. */
  join<T extends Out>(channel: Channel<T>, topic: string): void {
    if (this.raw.readyState !== WebSocket.OPEN) return;
    let topics = this.#joined.get(channel);
    if (!topics) {
      topics = new Set();
      this.#joined.set(channel, topics);
    }
    topics.add(topic);
    channel["~add"](topic, this);
  }

  leave<T extends Out>(channel: Channel<T>, topic: string): void {
    this.#joined.get(channel)?.delete(topic);
    channel["~remove"](topic, this);
  }

  close(code: number = CloseCode.Normal, reason = ""): void {
    this.raw.close(code, reason);
  }

  /** @internal */
  deliver(json: string): void {
    this.raw.sendText(json);
  }

  /** @internal Has the client connect again, and ask for what it needs. */
  missed(): void {
    this.close(CloseCode.TryAgain, "messages may be missing");
  }

  /** @internal Has the client connect again, to another process or once this one is back. */
  end(): void {
    this.close(CloseCode.TryAgain, "the server is stopping");
  }

  /** @internal */
  "~leaveAll"(): void {
    for (const [channel, topics] of this.#joined) for (const topic of topics) channel["~remove"](topic, this);
    this.#joined.clear();
  }
}

/** What Bun keeps for each socket. */
export interface SocketState {
  readonly events: SocketEvents<any, any>;
  readonly receive: Schema | undefined;
  /** Where to note the socket while it is open. */
  clients?: Set<Client>;
  /** The app that it belongs to. */
  home?: Home | undefined;
  socket?: Socket;
}

/** Someone who stays connected, and has to go when the server stops. */
export interface Client {
  end(): void;
}

/** Turns the request into a socket, once the middleware has let it pass. */
export class UpgradeReply extends Reply<never, 101> {
  constructor(
    readonly state: SocketState,
    headers: Headers | undefined,
  ) {
    super(101, null, undefined, headers);
  }
}

/** Makes the handler of a route for sockets. */
export function upgradeWith(
  options: SocketOptions,
  setUp: (c: Context<any, any, any>) => MaybePromise<SocketEvents<any, any>>,
): (c: Context<any, any, any>) => MaybePromise<Reply> {
  return (c) => {
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket" || !c.req["~canUpgrade"]) {
      throw new HttpError(426, "this path is for WebSockets", { headers: { upgrade: "websocket" } });
    }
    // Otherwise any site that a user visits could connect with the user's cookies.
    if (!isAllowedOrigin(c.req, options.origins)) throw new HttpError(403, "this site may not connect");
    return then(setUp(c), (events) => new UpgradeReply({ events, receive: options.receive }, c["~headers"]));
  };
}

/** What `Bun.serve` needs to serve the sockets of any app. */
export const socketHandler: Bun.WebSocketHandler<SocketState> = {
  maxPayloadLength: MAX_MESSAGE_BYTES,
  // A client that doesn't keep up is closed. The default is to leave out messages without a word.
  backpressureLimit: 4 * MAX_MESSAGE_BYTES,
  closeOnBackpressureLimit: true,

  open(raw) {
    const socket = new Socket(raw);
    raw.data.socket = socket;
    raw.data.clients?.add(socket);
    const { events } = raw.data;
    if (events.open) guard(events, socket, () => withHome(raw.data.home, () => events.open!(socket)));
  },

  message(raw, data) {
    const { events, receive } = raw.data;
    const socket = raw.data.socket!;
    const receiveIt = () => {
      if (typeof data !== "string") return events.binary?.(socket, new Uint8Array(data));
      const message = parse(data);
      if (!receive) return events.message?.(socket, message);
      return then(validate("message", receive, message), (message) => events.message?.(socket, message));
    };
    guard(events, socket, () => withHome(raw.data.home, receiveIt));
  },

  close(raw, code, reason) {
    const { events } = raw.data;
    const socket = raw.data.socket!;
    raw.data.clients?.delete(socket);
    socket["~leaveAll"]();
    if (events.close) {
      guard(events, socket, () => withHome(raw.data.home, () => events.close!(socket, code, reason)));
    }
  },
};

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new HttpError(400, "the message is no JSON", { cause });
  }
}

/** Runs one of the events, and gives its errors to `error`. */
function guard(events: SocketEvents, socket: Socket, run: () => MaybePromise<void>): void {
  attempt(run, (error) => {
    const { error: handle } = events;
    if (handle)
      attempt(
        () => handle.call(events, socket, error),
        (another) => closeFor(another, socket),
      );
    else closeFor(error, socket);
  });
}

function attempt(run: () => MaybePromise<void>, fail: (error: unknown) => void): void {
  try {
    const result = run();
    if (result instanceof Promise) result.catch(fail);
  } catch (error) {
    fail(error);
  }
}

function closeFor(error: unknown, socket: Socket): void {
  if (error instanceof HttpError) {
    // A longer reason isn't allowed.
    socket.close(CloseCode.Refused, error.message.slice(0, 40));
  } else {
    log.error("a socket failed", { error });
    socket.close(CloseCode.Failed, "internal server error");
  }
}
