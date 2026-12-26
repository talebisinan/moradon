import { log } from "./log.ts";
import { MessageQueue } from "./message-queue.ts";

/** How often a silent stream sends something, which Bun and proxies need to keep it open. */
const PING_MS = 8_000;

const encoder = new TextEncoder();
const PING = encoder.encode(": ping\n\n");

export interface EventStream {
  readonly stream: ReadableStream<Uint8Array>;
  /** Ends the stream now. */
  end(): void;
  /** Resolves once the stream has ended, for whatever reason. */
  readonly ended: Promise<void>;
}

/** The next value as JSON. What a channel gives has that already, unless a loop around it filters or changes it. */
async function nextData(iterator: AsyncIterator<unknown>): Promise<IteratorResult<string | undefined>> {
  if (iterator instanceof MessageQueue) return iterator.nextJson();
  const result = await iterator.next();
  return result.done ? result : { done: false, value: JSON.stringify(result.value) };
}

/** Turns values into server-sent events, whose data is JSON. The signal ends with the stream. */
export function toEventStream<T>(source: (signal: AbortSignal) => AsyncIterable<T>): EventStream {
  const abort = new AbortController();
  const { promise: ended, resolve } = Promise.withResolvers<void>();
  let iterator: AsyncIterator<T>;
  let ping: Timer;
  let output: ReadableStreamDefaultController<Uint8Array>;
  const stop = () => {
    clearInterval(ping);
    abort.abort();
    resolve();
  };
  /** Doesn't wait for the source, since a generator only ends once what it waits for is there. */
  const abandonSource = () => {
    iterator.return?.()?.catch(() => {});
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      output = controller;
      iterator = source(abort.signal)[Symbol.asyncIterator]();
      // This also makes the server send the headers, before there is any value.
      controller.enqueue(PING);
      ping = setInterval(() => controller.enqueue(PING), PING_MS);
    },
    async pull(controller) {
      try {
        const { value: data, done } = await nextData(iterator);
        if (abort.signal.aborted) return;
        if (done) {
          stop();
          controller.close();
        } else {
          controller.enqueue(encoder.encode(`data: ${data}\n\n`));
        }
      } catch (error) {
        if (abort.signal.aborted) return;
        log.error("events ended by an error", { error });
        stop();
        controller.error(error);
      }
    },
    cancel() {
      stop();
      abandonSource();
    },
  });
  const end = () => {
    if (abort.signal.aborted) return;
    stop();
    output.close();
    abandonSource();
  };
  return { stream, end, ended };
}
