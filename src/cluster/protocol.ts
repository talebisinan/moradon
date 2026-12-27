import type { Team } from "../serving/app-server.ts";
import type { ServeSettings } from "../serving/settings.ts";

/** How a worker finds its supervisor. */
export const HUB_VARIABLE = "MORADON_HUB";
export const WORKER_VARIABLE = "MORADON_WORKER";

/** Says that a process is the guard, and what it has to know. */
export const GUARD_VARIABLE = "MORADON_GUARD";
export interface Guarded {
  /** What the supervisor leaves behind if it is killed. */
  readonly folder: string;
  /** How long workers have to stop by themselves. */
  readonly stopMs: number;
}

/** Where a worker finds the socket for shared memory: after stdin, stdout and stderr. */
export const SHM_DESCRIPTOR = 3;

/** What a worker tells its supervisor. */
export type FromWorker =
  | { readonly type: "hello"; readonly worker: number }
  /** It takes requests. */
  | { readonly type: "ready" }
  /** It answers a `ping`, so its event loop runs. */
  | { readonly type: "pong" }
  /** It asks to hear once all others have handled what it has published before. */
  | { readonly type: "settle"; readonly id: number }
  /** It has handled all that came before that `sync`. */
  | { readonly type: "synced"; readonly id: number }
  /** It asks to count a request. */
  | {
      readonly type: "hit";
      readonly id: number;
      readonly name: string;
      readonly key: string;
      readonly windowMs: number;
    };

/** What a supervisor tells a worker. */
export type ToWorker =
  | { readonly type: "start"; readonly app: string; readonly settings: ServeSettings; readonly team: Team }
  | { readonly type: "ping" }
  | { readonly type: "sync"; readonly id: number }
  | { readonly type: "settled"; readonly id: number }
  /** Finish what is under way, and end. `isReplaced` says that another worker takes new requests. */
  | { readonly type: "stop"; readonly isReplaced: boolean }
  | { readonly type: "hits"; readonly id: number; readonly count: number; readonly endsAt: number };

/** A channel's message, as bytes that the supervisor passes on without reading them. */
export function encodeBroadcast(channel: string, topic: string, json: string): Buffer {
  // JSON has no line breaks outside of its strings, and escapes them there.
  return Buffer.from(`${JSON.stringify([channel, topic])}\n${json}`);
}

export function decodeBroadcast(bytes: Buffer): readonly [channel: string, topic: string, json: string] {
  const end = bytes.indexOf(10);
  const [channel, topic] = JSON.parse(bytes.toString("utf8", 0, end));
  return [channel, topic, bytes.toString("utf8", end + 1)];
}
