import type { Context } from "../context.ts";
import { type MaybePromise, then } from "../maybe-promise.ts";
import type { Middleware } from "../middleware.ts";
import { Reply } from "../reply.ts";

export interface CompressOptions {
  /** Replies with fewer bytes stay as they are, 1024 by default. */
  readonly minBytes?: number;
}

/** Files that are larger are sent as they are, since they would have to be in memory as a whole. */
const MAX_FILE_BYTES = 2 ** 20;

/** From this size on another thread does the work, so that other requests go on meanwhile. */
const LARGE_BYTES = 32 * 2 ** 10;

const COMPRESSIBLE =
  /^(?:text\/(?!event-stream)|application\/(?:[\w.-]+\+)?(?:json|xml|javascript)|image\/svg\+xml)/i;

const encoder = new TextEncoder();

const ENCODERS = {
  zstd: {
    now: (bytes: Uint8Array<ArrayBuffer>) => Bun.zstdCompressSync(bytes, { level: 3 }),
    later: (bytes: Uint8Array<ArrayBuffer>) => Bun.zstdCompress(bytes, { level: 3 }),
  },
  gzip: {
    now: (bytes: Uint8Array<ArrayBuffer>) => Bun.gzipSync(bytes, { level: 6 }),
    later: async (bytes: Uint8Array<ArrayBuffer>) => {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
      return new Response(stream).bytes();
    },
  },
} as const;
type Encoding = keyof typeof ENCODERS;

/** Whether a client takes an encoding, by its `Accept-Encoding`. */
export function accepts(header: string | undefined, encoding: string): boolean {
  let others = false;
  for (const part of header?.toLowerCase().split(",") ?? []) {
    const [name, ...parameters] = part.split(";").map((text) => text.trim());
    const isRefused = parameters.some((parameter) => /^q=0(?:\.0*)?$/.test(parameter));
    if (name === encoding) return !isRefused;
    if (name === "*") others = !isRefused;
  }
  return others;
}

/**
 * Makes text, JSON and the like smaller for clients that can read that, with zstd or gzip. Streams and events stay
 * as they are.
 *
 * Don't use it for replies that have both a secret and something that another site can choose, such as a search
 * term: the size would tell that site about the secret.
 */
export function compress({ minBytes = 1024 }: CompressOptions = {}): Middleware {
  return (c, next) => then(next(), (reply) => compressReply(c as unknown as Context, reply, minBytes));
}

function compressReply(c: Context, reply: Reply, minBytes: number): MaybePromise<Reply> {
  const { body } = reply;
  if (body === null || body instanceof ReadableStream) return reply;
  if (body instanceof Blob && body.size > MAX_FILE_BYTES) return reply;
  // A character has at least one byte, so this never leaves out what is long enough, but for a few in between.
  const size = typeof body === "string" ? body.length : body instanceof Blob ? body.size : body.byteLength;
  if (size < minBytes) return reply;
  const { headers } = reply;
  if (!COMPRESSIBLE.test(headers.get("content-type") ?? "")) return reply;
  if (headers.has("content-encoding") || /no-transform/i.test(headers.get("cache-control") ?? ""))
    return reply;
  // Also for those who get it as it is, since a cache may have it for others.
  if (!/(?:^|,)\s*(?:accept-encoding|\*)\s*(?:,|$)/i.test(headers.get("vary") ?? "")) {
    headers.append("vary", "accept-encoding");
  }
  const wanted = c.req.header("accept-encoding");
  const encoding = (["zstd", "gzip"] as const).find((name) => accepts(wanted, name));
  if (!encoding) return reply;
  if (body instanceof Blob) {
    return body.bytes().then((bytes) => encode(reply, bytes, encoding));
  }
  return encode(reply, typeof body === "string" ? encoder.encode(body) : body, encoding);
}

function encode(reply: Reply, bytes: Uint8Array, encoding: Encoding): MaybePromise<Reply> {
  const { now, later } = ENCODERS[encoding];
  const input = bytes as Uint8Array<ArrayBuffer>;
  return then<Uint8Array, Reply>(input.length < LARGE_BYTES ? now(input) : later(input), (smaller) => {
    if (smaller.length >= bytes.length) return reply;
    const { headers } = reply;
    headers.set("content-encoding", encoding);
    headers.delete("content-length");
    const etag = headers.get("etag");
    // The bytes are others now, though they mean the same.
    if (etag && !etag.startsWith("W/")) headers.set("etag", `W/${etag}`);
    return new Reply(reply.status, smaller, undefined, headers);
  });
}
