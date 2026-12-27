import type { Bus } from "./bus.ts";
import { clusterLink } from "./cluster/link.ts";
import { currentHome, withoutWork } from "./current.ts";
import { firstHome, type Home, isServed } from "./home.ts";
import type { Jsonify } from "./json.ts";
import { log } from "./log.ts";
import { MessageQueue } from "./message-queue.ts";

/** How many messages may wait for a loop of `listen` that is too slow, before the loop ends. */
const MAX_WAITING = 1024;

export interface ChannelOptions {
  /**
   * Carries the messages to processes that weren't started by the same `serve`, such as on other machines. By
   * default that is the bus of `app.with(bus)`. Without any, they reach all processes of this one's `serve`.
   */
  readonly bus?: Bus;
}

export interface SubscribeOptions {
  /** Runs when messages may have been lost between processes, so that the listener can look for them. */
  readonly onMissed?: () => void;
}

/** @internal */
export interface Subscriber {
  /** `parse` reads the message once, however many subscribers need that. */
  deliver(json: string, parse: () => unknown): void;
  missed(): void;
}

/** Those that are in use, for `serve` to connect before it lets anyone in. */
const channels = new Set<WeakRef<Channel<any>>>();

/**
 * @internal Resolves once all channels get the messages of other processes. Those that no app has yet are taken for
 * channels of the one that starts now, which was made at `madeAt`.
 */
export async function connectChannels(home: Home, madeAt: number): Promise<void> {
  const connections: Promise<void>[] = [];
  for (const reference of channels) {
    const channel = reference.deref();
    if (channel) connections.push(channel["~start"](home, madeAt));
    else channels.delete(reference);
  }
  await Promise.all(connections);
}

/**
 * Carries messages from whoever publishes them to whoever listens to their topic, such as a room or a user.
 * Sockets join it, event streams listen to it, and it can carry the events of a domain to its listeners.
 *
 * Messages reach listeners in every process, as what is left of them after JSON. A channel keeps nothing for
 * those who listen later. If messages may have been lost between processes, it doesn't hide that: sockets close
 * and streams end, so that their clients connect again and ask for what they need.
 */
export class Channel<T> {
  readonly name: string;
  readonly #ownBus: Bus | undefined;
  /** The app that this is for. It's only a guess until code of an app uses this. */
  #home: Home | undefined;
  #isSure = false;
  readonly #topics = new Map<string, Set<Subscriber>>();
  /** The bus whose messages come in. Another one can take its place when an app starts. */
  #connection: { readonly bus: Bus | undefined; readonly done: Promise<void> } | undefined;

  /** Channels with the same name are one, across processes. */
  constructor(name: string, options: ChannelOptions = {}) {
    this.name = name;
    this.#ownBus = options.bus;
    channels.add(new WeakRef(this));
  }

  /**
   * Gives a message to everyone who listens to the topic, except perhaps for the socket that caused it.
   * Everyone gets the messages of one process in order, but those of different processes in any.
   */
  publish(topic: string, message: T, options: { readonly except?: object } = {}): void {
    const json = JSON.stringify(message);
    if (json === undefined) throw new TypeError(`a ${typeof message} can't be sent as JSON`);
    this["~settle"]();
    this.#bus?.publish(this.name, topic, json);
    this.#deliver(topic, json, options.except);
  }

  /** @internal Resolves once other processes have handled what this one has published, if the bus can tell. */
  async "~settled"(): Promise<void> {
    await this.#bus?.settled?.();
  }

  /** Calls the listener for each message of the topic, until the function that this gives is called. */
  subscribe(
    topic: string,
    listener: (message: Jsonify<T>) => void,
    { onMissed = () => {} }: SubscribeOptions = {},
  ): () => void {
    const subscriber: Subscriber = {
      // The request that publishes may be called off, but that is no concern of those who listen.
      deliver: (_, parse) => withoutWork(() => listener(parse() as Jsonify<T>)),
      missed: onMissed,
    };
    this["~add"](topic, subscriber);
    return () => this["~remove"](topic, subscriber);
  }

  /** Gives the messages from now on to a `for await` loop, or to `c.events`. It ends if any are lost. */
  listen(topic: string): AsyncIterableIterator<Jsonify<T>> {
    const queue = new MessageQueue<Jsonify<T>>(MAX_WAITING, () => this["~remove"](topic, subscriber));
    const subscriber: Subscriber = {
      deliver: (json, parse) => queue.push({ json, parse: parse as () => Jsonify<T> }),
      missed: () => queue.end(),
    };
    this["~add"](topic, subscriber);
    return queue;
  }

  /** How many listen to the topic in this process. The others have listeners of their own. */
  localCount(topic: string): number {
    return this.#topics.get(topic)?.size ?? 0;
  }

  /** @internal */
  "~add"(topic: string, subscriber: Subscriber): void {
    this["~settle"]();
    this.#connectSoon();
    let subscribers = this.#topics.get(topic);
    if (!subscribers) {
      subscribers = new Set();
      this.#topics.set(topic, subscribers);
    }
    subscribers.add(subscriber);
  }

  /** @internal */
  "~remove"(topic: string, subscriber: Subscriber): void {
    const subscribers = this.#topics.get(topic);
    subscribers?.delete(subscriber);
    if (subscribers?.size === 0) this.#topics.delete(topic);
  }

  /** @internal Finds out whose channel this is, by the first app whose code uses it. */
  "~settle"(): void {
    if (this.#ownBus || (this.#isSure && isServed(this.#home))) return;
    const home = currentHome();
    if (!isServed(home)) return;
    this.#home = home;
    this.#isSure = true;
    // Those who listened before still have the bus of the guess.
    if (this.#topics.size > 0 && this.#connection?.bus !== this.#bus) this.#connectSoon();
  }

  /** @internal */
  "~start"(home: Home, madeAt: number): Promise<void> {
    if (!isServed(this.#home)) {
      this.#home = home;
      this.#isSure = false;
    } else if (!this.#ownBus && !this.#isSure && this.#home.bus !== home.bus) {
      // Those of the framework are used in requests, which settles it. An app that was made later has later channels.
      const isUnclear = madeAt < this.#home.startedAt && this.#topics.size > 0;
      if (isUnclear && !this.name.startsWith("moradon/")) {
        log.warn("it isn't clear which app in this process a channel is for, so give it a bus by `{ bus }`", {
          channel: this.name,
        });
      }
    }
    return this["~connect"]();
  }

  #connectSoon(): void {
    this["~connect"]().catch((error) => log.error(`channel "${this.name}" gets no messages`, { error }));
  }

  /** @internal Lets the messages of other processes in, once for each bus. */
  "~connect"(): Promise<void> {
    const bus = this.#bus;
    if (!this.#connection || this.#connection.bus !== bus) {
      const done = this.#subscribeTo(bus).catch((error) => {
        if (this.#connection?.done === done) this.#connection = undefined;
        throw error;
      });
      this.#connection = { bus, done };
    }
    return this.#connection.done;
  }

  get #bus(): Bus | undefined {
    if (this.#ownBus) return this.#ownBus;
    return (isServed(this.#home) ? this.#home : firstHome())?.bus ?? clusterLink();
  }

  async #subscribeTo(bus: Bus | undefined): Promise<void> {
    // One that this no longer uses may still have messages.
    const isCurrent = () => this.#bus === bus;
    await bus?.subscribe(this.name, {
      receive: (topic, json) => {
        if (isCurrent()) this.#deliver(topic, json);
      },
      missed: () => {
        if (!isCurrent()) return;
        for (const subscribers of [...this.#topics.values()]) {
          this.#callEach(subscribers, (subscriber) => subscriber.missed());
        }
      },
    });
  }

  #deliver(topic: string, json: string, except?: object): void {
    const subscribers = this.#topics.get(topic);
    if (!subscribers) return;
    let message: unknown;
    let isParsed = false;
    const parse = () => {
      if (!isParsed) message = JSON.parse(json);
      isParsed = true;
      return message;
    };
    this.#callEach(subscribers, (subscriber) => {
      if (subscriber !== except) subscriber.deliver(json, parse);
    });
  }

  #callEach(subscribers: Set<Subscriber>, call: (subscriber: Subscriber) => void): void {
    // A copy, since a listener may leave or join while it runs.
    for (const subscriber of [...subscribers]) {
      try {
        call(subscriber);
      } catch (error) {
        // The others still get it.
        log.error("a listener failed", { channel: this.name, error });
      }
    }
  }
}
