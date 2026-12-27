/** What a channel does with the messages that other processes publish. */
export interface BusSubscriber {
  receive(topic: string, json: string): void;
  /** Some messages may have been lost, such as while a connection was broken. */
  missed(): void;
}

/**
 * Carries the messages of channels between processes. `PostgresBus` is one, and the processes of one `serve`
 * have one of their own.
 */
export interface Bus {
  /** Gives a message to the subscribers in all other processes. Messages of one process stay in order. */
  publish(channel: string, topic: string, json: string): void;
  /** Resolves once the messages of others arrive. */
  subscribe(channel: string, subscriber: BusSubscriber): Promise<void>;
  /** Resolves once all others have handled what this process has published before, if the bus can tell. */
  settled?(): Promise<void>;
}

/** The subscribers of this process, by channel. */
export class BusSubscribers {
  readonly #byChannel = new Map<string, Set<BusSubscriber>>();

  add(channel: string, subscriber: BusSubscriber): void {
    const subscribers = this.#byChannel.get(channel);
    if (subscribers) subscribers.add(subscriber);
    else this.#byChannel.set(channel, new Set([subscriber]));
  }

  receive(channel: string, topic: string, json: string): void {
    for (const subscriber of this.#byChannel.get(channel) ?? []) subscriber.receive(topic, json);
  }

  missed(): void {
    for (const subscribers of this.#byChannel.values()) for (const each of subscribers) each.missed();
  }
}
