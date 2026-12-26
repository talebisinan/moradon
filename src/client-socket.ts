import { AsyncQueue } from "./async-queue.ts";

const FIRST_RETRY_MS = 250;
const LAST_RETRY_MS = 30_000;

/** How many messages may wait for a connection, or for a loop that is too slow. */
const MAX_WAITING = 1024;

/** The server closed on purpose, so that connecting again wouldn't help. */
const FINAL_CODES = new Set([1000, 1008]);

export interface SocketClosed {
  readonly code: number;
  readonly reason: string;
  /** Whether this tries to connect again. */
  readonly willReconnect: boolean;
}

interface Listeners<In> {
  open: () => void;
  message: (message: In) => void;
  close: (event: SocketClosed) => void;
}

/**
 * A client's end of a socket. It connects again when the connection breaks, waiting longer each time. The
 * server then sees a new socket, so `open` is the place to ask for what was missed.
 */
export class ClientSocket<In = unknown, Out = unknown> implements AsyncIterable<In>, Disposable {
  readonly #open: () => WebSocket;
  readonly #listeners: { [K in keyof Listeners<In>]: Set<Listeners<In>[K]> } = {
    open: new Set(),
    message: new Set(),
    close: new Set(),
  };
  /** Messages for the next connection. */
  readonly #waiting: string[] = [];
  #socket: WebSocket | undefined;
  #retries = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #isClosed = false;

  /** @internal */
  constructor(open: () => WebSocket) {
    this.#open = open;
    this.#connect();
  }

  /** Whether it is connected now. */
  get isOpen(): boolean {
    return this.#socket?.readyState === WebSocket.OPEN;
  }

  /** Sends a message, once there is a connection. A message is lost if the connection breaks right after. */
  send(message: Out): void {
    if (this.#isClosed) throw new Error("the socket is closed");
    const text = JSON.stringify(message);
    if (this.isOpen) this.#socket!.send(text);
    else if (this.#waiting.length < MAX_WAITING) this.#waiting.push(text);
    else throw new Error("too many messages wait for a connection");
  }

  /** Calls the listener whenever that happens, until the function that this gives is called. */
  on<K extends keyof Listeners<In>>(event: K, listener: Listeners<In>[K]): () => void {
    this.#listeners[event].add(listener);
    return () => this.#listeners[event].delete(listener);
  }

  /** Gives the messages from now on to a `for await` loop, until the socket closes for good. */
  [Symbol.asyncIterator](): AsyncIterator<In> {
    const queue = new AsyncQueue<In>(MAX_WAITING, () => {
      stopMessages();
      stopClose();
    });
    const stopMessages = this.on("message", (message) => queue.push(message));
    const stopClose = this.on("close", ({ willReconnect }) => {
      if (!willReconnect) queue.end();
    });
    if (this.#isClosed) queue.end();
    return queue;
  }

  close(): void {
    if (this.#isClosed) return;
    this.#isClosed = true;
    clearTimeout(this.#timer);
    // A connection that has already ended would give no event any more.
    if (this.#socket) this.#socket.close(1000);
    else this.#emit("close", { code: 1000, reason: "", willReconnect: false });
  }

  [Symbol.dispose](): void {
    this.close();
  }

  #connect(): void {
    const socket = this.#open();
    this.#socket = socket;
    socket.onopen = () => {
      this.#retries = 0;
      this.#emit("open");
      for (const text of this.#waiting.splice(0)) socket.send(text);
    };
    socket.onmessage = ({ data }) => {
      if (typeof data === "string") this.#emit("message", JSON.parse(data));
    };
    // An error is always followed by this.
    socket.onclose = ({ code, reason }) => {
      this.#socket = undefined;
      const willReconnect = !this.#isClosed && !FINAL_CODES.has(code);
      if (willReconnect) this.#timer = setTimeout(() => this.#connect(), this.#nextDelay());
      else this.#isClosed = true;
      this.#emit("close", { code, reason, willReconnect });
    };
  }

  /** Doubles each time. The random part keeps clients from coming back all at once after a restart. */
  #nextDelay(): number {
    const most = Math.min(FIRST_RETRY_MS * 2 ** this.#retries++, LAST_RETRY_MS);
    return most * (0.5 + Math.random() / 2);
  }

  #emit<K extends keyof Listeners<In>>(event: K, ...values: Parameters<Listeners<In>[K]>): void {
    for (const listener of [...this.#listeners[event]]) {
      (listener as (...values: Parameters<Listeners<In>[K]>) => void)(...values);
    }
  }
}
