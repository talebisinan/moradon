import { type Bus, type BusSubscriber, BusSubscribers } from "../bus.ts";
import type { Hits, RateLimitStore } from "../rate-limit-store.ts";
import { connectFrames, type FrameSocket } from "./frames.ts";
import { decodeBroadcast, encodeBroadcast, type FromWorker, type ToWorker } from "./protocol.ts";

type StartMessage = Extract<ToWorker, { type: "start" }>;
type StopMessage = Extract<ToWorker, { type: "stop" }>;

interface Orders {
  start(message: StartMessage): void;
  /** The supervisor wants this process to end, or has died itself. */
  stop(message: StopMessage): void;
}

let current: ClusterLink | undefined;

/** The link to the supervisor, if this process is one of its workers. */
export function clusterLink(): ClusterLink | undefined {
  return current;
}

/** A worker's connection to its supervisor, and through that to the other workers. */
export class ClusterLink implements Bus, RateLimitStore {
  readonly isShared = true;
  readonly #subscribers = new BusSubscribers();
  readonly #hits = new Map<number, (hits: Hits) => void>();
  #socket!: FrameSocket<FromWorker, ToWorker>;
  readonly #settling = new Map<number, () => void>();
  #lastId = 0;

  /** Connects this process. All its channels and limits use the link from then on. */
  static async open(path: string, worker: number, orders: Orders): Promise<ClusterLink> {
    const link = new ClusterLink();
    link.#socket = await connectFrames<FromWorker, ToWorker>(path, {
      control: (message) => link.#handle(message, orders),
      broadcast: (bytes) => link.#subscribers.receive(...decodeBroadcast(bytes)),
      missed: () => link.#subscribers.missed(),
      closed: () => {
        for (const resolve of link.#settling.values()) resolve();
        orders.stop({ type: "stop", isReplaced: false });
      },
    });
    link.#socket.control({ type: "hello", worker });
    current = link;
    return link;
  }

  ready(): void {
    this.#socket.control({ type: "ready" });
  }

  publish(channel: string, topic: string, json: string): void {
    this.#socket.broadcast(encodeBroadcast(channel, topic, json));
  }

  async subscribe(channel: string, subscriber: BusSubscriber): Promise<void> {
    this.#subscribers.add(channel, subscriber);
  }

  hit(name: string, key: string, windowMs: number): Promise<Hits> {
    const id = ++this.#lastId;
    this.#socket.control({ type: "hit", id, name, key, windowMs });
    return new Promise((resolve) => this.#hits.set(id, resolve));
  }

  settled(): Promise<void> {
    const id = ++this.#lastId;
    this.#socket.control({ type: "settle", id });
    return new Promise((resolve) => this.#settling.set(id, resolve));
  }

  /** Sends what is left, such as the last messages of channels. */
  async close(): Promise<void> {
    await this.#socket.flushed();
    this.#socket.close();
  }

  #handle(message: ToWorker, orders: Orders): void {
    switch (message.type) {
      case "start":
        orders.start(message);
        break;
      case "stop":
        orders.stop(message);
        break;
      case "ping":
        this.#socket.control({ type: "pong" });
        break;
      case "sync":
        // What was published before came before this, and is handled by now.
        this.#socket.control({ type: "synced", id: message.id });
        break;
      case "settled":
        this.#settling.get(message.id)?.();
        this.#settling.delete(message.id);
        break;
      case "hits":
        this.#hits.get(message.id)?.(message);
        this.#hits.delete(message.id);
    }
  }
}
