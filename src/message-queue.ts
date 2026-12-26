import { AsyncQueue } from "./async-queue.ts";

/** A message as it arrived, which is parsed only if someone wants its value. */
interface Message<T> {
  readonly json: string;
  readonly parse: () => T;
}

/**
 * The messages of a channel for one loop. It gives their values, and to whoever only sends them on, such as
 * `c.events`, the JSON that they came as, which then isn't made again.
 */
export class MessageQueue<T> implements AsyncIterableIterator<T> {
  readonly #messages: AsyncQueue<Message<T>>;

  constructor(limit: number, onEnd: () => void) {
    this.#messages = new AsyncQueue(limit, onEnd);
  }

  push(message: Message<T>): void {
    this.#messages.push(message);
  }

  end(): void {
    this.#messages.end();
  }

  next(): Promise<IteratorResult<T>> {
    return this.#take(({ parse }) => parse());
  }

  /** The next message as JSON. A loop that filters or changes messages takes them by `next` instead. */
  nextJson(): Promise<IteratorResult<string>> {
    return this.#take(({ json }) => json);
  }

  return(): Promise<IteratorResult<T>> {
    return this.#messages.return() as Promise<IteratorResult<T>>;
  }

  [Symbol.asyncIterator](): this {
    return this;
  }

  async #take<R>(read: (message: Message<T>) => R): Promise<IteratorResult<R>> {
    const result = await this.#messages.next();
    return result.done ? result : { done: false, value: read(result.value) };
  }
}
