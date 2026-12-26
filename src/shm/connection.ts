import { Client, type ClientOptions } from "shm-transport";
import type { Connection, ServiceRequest, ServiceResponse } from "../client.ts";
import { withTimeout } from "../timeout.ts";
import { readResponse, writeRequest } from "./envelope.ts";

export interface ShmOptions extends ClientOptions {
  /**
   * How many connections to use, 1 by default. Each goes to one process of the service, so one connection
   * can't use more than one of them.
   */
  readonly connections?: number;
}

/** How often to send a request again that a server has turned away because it was stopping. */
const MAX_TURNED_AWAY = 20;
const TURNED_AWAY_PAUSE_MS = 5;

/**
 * Reaches an app that is served over shared memory at this path. It connects for the first request, and again
 * after the service has gone away. Requests that were under way then fail with a `TransportError`, and aren't
 * repeated, since the service may have acted on them.
 */
export function shm(path: string, options: ShmOptions = {}): ShmConnection {
  return new ShmConnection(path, options);
}

export class ShmConnection implements Connection, Disposable {
  readonly #lanes: readonly Lane[];

  constructor(path: string, { connections = 1, ...options }: ShmOptions) {
    if (!Number.isInteger(connections) || connections < 1) {
      throw new RangeError(`connections has to be a whole number from 1, not ${connections}`);
    }
    this.#lanes = Array.from({ length: connections }, () => new Lane(path, options));
  }

  send(request: ServiceRequest): Promise<ServiceResponse> {
    return withTimeout(this.#leastBusy().send(request), request.timeoutMs);
  }

  /** Closes the connections. Requests that are under way fail. */
  close(): void {
    for (const lane of this.#lanes) lane.close();
  }

  [Symbol.dispose](): void {
    this.close();
  }

  #leastBusy(): Lane {
    let best = this.#lanes[0]!;
    for (const lane of this.#lanes) if (lane.underWay < best.underWay) best = lane;
    return best;
  }
}

/** A client and its requests that aren't answered yet. */
interface Link {
  readonly client: Client;
  underWay: number;
  /** Whether to close it once there are none left. */
  isLeaving: boolean;
}

/** One connection at a time, to one process of the service. */
class Lane {
  readonly #path: string;
  readonly #options: ClientOptions;
  /** The link once it is connected, which spares a request the wait for a promise. */
  #link: Link | undefined;
  #connecting: Promise<Link> | undefined;
  #underWay = 0;
  #isClosed = false;

  constructor(path: string, options: ClientOptions) {
    this.#path = path;
    this.#options = options;
  }

  /** How many requests aren't answered yet. */
  get underWay(): number {
    return this.#underWay;
  }

  async send(request: ServiceRequest): Promise<ServiceResponse> {
    this.#underWay++;
    try {
      for (let tries = 1; ; tries++) {
        const link = this.#link?.client.isOpen ? this.#link : await this.#connect();
        const response = await this.#call(link, request);
        if (response) return response;
        if (tries === MAX_TURNED_AWAY) throw new Error("the service is stopping");
        if (tries > 1) await new Promise((resolve) => setTimeout(resolve, TURNED_AWAY_PAUSE_MS));
      }
    } finally {
      this.#underWay--;
    }
  }

  close(): void {
    this.#isClosed = true;
    this.#link?.client.close();
    this.#link = undefined;
  }

  /** Gives nothing if the server has turned the request away, which has the next one use another link. */
  async #call(link: Link, request: ServiceRequest): Promise<ServiceResponse | undefined> {
    link.underWay++;
    try {
      const response = await link.client.call(writeRequest(request), readResponse);
      if (!response) {
        link.isLeaving = true;
        if (this.#link === link) this.#link = undefined;
      }
      return response;
    } finally {
      link.underWay--;
      if (link.isLeaving && link.underWay === 0) link.client.close();
    }
  }

  /** Connects once, however many requests wait for it. */
  #connect(): Promise<Link> {
    if (this.#isClosed) return Promise.reject(new Error("the connection is closed"));
    this.#connecting ??= this.#open().finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }

  async #open(): Promise<Link> {
    const client = await Client.connect(this.#path, this.#options);
    if (this.#isClosed) {
      client.close();
      throw new Error("the connection is closed");
    }
    this.#link = { client, underWay: 0, isLeaving: false };
    return this.#link;
  }
}
