/** What clients need for server-sent events, without anything of the server's. */

export const EVENT_STREAM_TYPE = "text/event-stream";

export function isEventStream(contentType: string | null | undefined): boolean {
  return contentType?.startsWith(EVENT_STREAM_TYPE) ?? false;
}

/** Reads the values of server-sent events until the stream ends. */
export async function* readEventStream(stream: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    text += decoder.decode(chunk, { stream: true });
    const events = text.split("\n\n");
    text = events.pop()!;
    for (const event of events) if (event.startsWith("data: ")) yield JSON.parse(event.slice(6));
  }
}
