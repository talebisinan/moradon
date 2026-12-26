import type { Socket, UnixSocketListener } from "bun";
import { log } from "../log.ts";

/** How much may wait for a peer that is too slow, before broadcasts to it are dropped. */
const MAX_WAITING_BYTES = 32 * 2 ** 20;
const MAX_FRAME_BYTES = 2 ** 30;
const HEADER_BYTES = 5;

/** A message of a channel, which goes on to the other processes as it is, or anything else as JSON. */
const Kind = { Control: 0, Broadcast: 1 } as const;

export interface FrameHandler<In> {
  control(message: In): void;
  broadcast(bytes: Buffer): void;
  /** The peer had to drop broadcasts, and now goes on. */
  missed(): void;
  closed(): void;
}

/** What tells the peer that broadcasts were dropped. */
const MISSED = { type: "~missed" } as const;

/** One end of a local connection that carries whole messages. */
export class FrameSocket<Out extends object, In extends object> {
  readonly #socket: Socket<unknown>;
  readonly #handler: FrameHandler<In>;
  /** What to send. It goes out together, once the code that is running has finished. */
  #outgoing: Buffer[] = [];
  #outgoingBytes = 0;
  #isFlushing = false;
  #hasDropped = false;
  #incoming: Buffer = Buffer.alloc(0);
  #isClosed = false;
  #onFlushed: (() => void)[] = [];

  constructor(socket: Socket<unknown>, handler: FrameHandler<In>) {
    this.#socket = socket;
    this.#handler = handler;
  }

  control(message: Out | typeof MISSED): void {
    this.#push(Kind.Control, Buffer.from(JSON.stringify(message)));
  }

  /** Sends a channel's message, or drops it if the peer doesn't keep up, and tells it so later. */
  broadcast(bytes: Buffer): void {
    if (this.#hasDropped || this.#outgoingBytes > MAX_WAITING_BYTES) this.#hasDropped = true;
    else this.#push(Kind.Broadcast, bytes);
  }

  /** Resolves once everything is handed to the system. */
  flushed(): Promise<void> {
    if (this.#isClosed || this.#outgoing.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.#onFlushed.push(resolve));
  }

  close(): void {
    this.#socket.end();
  }

  /** @internal */
  "~received"(chunk: Buffer): void {
    let bytes = this.#incoming.length > 0 ? Buffer.concat([this.#incoming, chunk]) : chunk;
    while (bytes.length >= HEADER_BYTES) {
      const length = bytes.readUInt32LE(0);
      if (length > MAX_FRAME_BYTES) throw new Error("the peer sends no frames");
      const end = HEADER_BYTES + length;
      if (bytes.length < end) break;
      this.#handle(bytes[4]!, bytes.subarray(HEADER_BYTES, end));
      bytes = bytes.subarray(end);
    }
    // The chunk's memory is used again.
    this.#incoming = Buffer.from(bytes);
  }

  /** @internal */
  "~drained"(): void {
    this.#flush();
  }

  /** @internal */
  "~closed"(): void {
    if (this.#isClosed) return;
    this.#isClosed = true;
    this.#outgoing = [];
    this.#settleFlushed();
    this.#handler.closed();
  }

  #handle(kind: number, bytes: Buffer): void {
    if (kind === Kind.Broadcast) {
      this.#handler.broadcast(bytes);
      return;
    }
    const message = JSON.parse(bytes.toString());
    if (message.type === MISSED.type) this.#handler.missed();
    else this.#handler.control(message);
  }

  #push(kind: number, bytes: Buffer): void {
    if (this.#isClosed) return;
    const header = Buffer.allocUnsafe(HEADER_BYTES);
    header.writeUInt32LE(bytes.length, 0);
    header[4] = kind;
    this.#outgoing.push(header, bytes);
    this.#outgoingBytes += HEADER_BYTES + bytes.length;
    if (this.#isFlushing) return;
    this.#isFlushing = true;
    queueMicrotask(() => this.#flush());
  }

  /** Writes what the system takes. The rest goes once it says that there is room. */
  #flush(): void {
    if (this.#isClosed) return;
    while (this.#outgoing.length > 0) {
      const bytes = this.#outgoing.length === 1 ? this.#outgoing[0]! : Buffer.concat(this.#outgoing);
      const written = Math.max(0, this.#socket.write(bytes));
      this.#outgoingBytes -= written;
      if (written < bytes.length) {
        this.#outgoing = [bytes.subarray(written)];
        return;
      }
      this.#outgoing = [];
      if (this.#hasDropped) {
        this.#hasDropped = false;
        this.control(MISSED);
      }
    }
    this.#isFlushing = false;
    this.#settleFlushed();
  }

  #settleFlushed(): void {
    for (const resolve of this.#onFlushed.splice(0)) resolve();
  }
}

type Data<Out extends object, In extends object> = { frames: FrameSocket<Out, In> };

const socketHandlers = {
  data: (socket: Socket<Data<any, any>>, chunk: Buffer) => socket.data.frames["~received"](chunk),
  drain: (socket: Socket<Data<any, any>>) => socket.data.frames["~drained"](),
  close: (socket: Socket<Data<any, any>>) => socket.data?.frames["~closed"](),
  error: (_: unknown, error: Error) => log.error("a connection between processes failed", { error }),
};

export async function connectFrames<Out extends object, In extends object>(
  path: string,
  handler: FrameHandler<In>,
): Promise<FrameSocket<Out, In>> {
  const socket = await Bun.connect<Data<Out, In>>({
    unix: path,
    socket: {
      ...socketHandlers,
      open: (socket) => {
        socket.data = { frames: new FrameSocket<Out, In>(socket, handler) };
      },
    },
  });
  return socket.data.frames;
}

/** Calls `accept` for each peer that connects, which says what to do with its messages. */
export function listenFrames<Out extends object, In extends object>(
  path: string,
  accept: (getSocket: () => FrameSocket<Out, In>) => FrameHandler<In>,
): UnixSocketListener<unknown> {
  return Bun.listen<Data<Out, In>>({
    unix: path,
    socket: {
      ...socketHandlers,
      open: (socket) => {
        const handler = accept(() => socket.data.frames);
        socket.data = { frames: new FrameSocket<Out, In>(socket, handler) };
      },
    },
  });
}
