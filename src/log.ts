import { AsyncLocalStorage } from "node:async_hooks";
import { isDeveloping } from "./developing.ts";

const LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LEVELS)[number];

/** What belongs to a message, such as `{ orderId: 7, error }`. */
export type LogDetails = Readonly<Record<string, unknown>>;

/** Writes messages, with details that can be searched for later. */
export interface Log {
  debug(message: string, details?: LogDetails | Error): void;
  info(message: string, details?: LogDetails | Error): void;
  warn(message: string, details?: LogDetails | Error): void;
  error(message: string, details?: LogDetails | Error): void;
  /** Gives a log that adds these details to each message. */
  with(details: LogDetails): Log;
}

const SECRET = /password|passwd|secret|token|authorization|cookie|api_?key/i;
const HIDDEN = "[hidden]";
const MAX_DEPTH = 6;

const COLORS: Record<LogLevel, string> = {
  debug: "\x1b[2m",
  info: "\x1b[32m",
  warn: "\x1b[33m",
  error: "\x1b[31m",
};
const DIM = "\x1b[2m";
const RESET = "\x1b[0m";

const context = new AsyncLocalStorage<LogDetails>();

/** Runs a function, in which each message has these details too, whoever writes it. */
export function withLogDetails<T>(details: LogDetails, task: () => T): T {
  return context.run({ ...context.getStore(), ...details }, task);
}

/** `LOG_LEVEL` says from which level on messages are written. In tests that is `warn` by default. */
function minLevel(): number {
  const { LOG_LEVEL = "", NODE_ENV } = process.env;
  const index = LEVELS.indexOf(LOG_LEVEL.toLowerCase() as LogLevel);
  return index >= 0 ? index : LEVELS.indexOf(NODE_ENV === "test" ? "warn" : "info");
}

/** `LOG_FORMAT` is `text` or `json`. By default people get text, and whatever collects the output JSON. */
function isText(): boolean {
  const { LOG_FORMAT } = process.env;
  return LOG_FORMAT ? LOG_FORMAT === "text" : isDeveloping() || process.stdout.isTTY === true;
}

class ConsoleLog implements Log {
  readonly #details: LogDetails;

  constructor(details: LogDetails) {
    this.#details = details;
  }

  debug(message: string, details?: LogDetails | Error): void {
    this.#write("debug", message, details);
  }

  info(message: string, details?: LogDetails | Error): void {
    this.#write("info", message, details);
  }

  warn(message: string, details?: LogDetails | Error): void {
    this.#write("warn", message, details);
  }

  error(message: string, details?: LogDetails | Error): void {
    this.#write("error", message, details);
  }

  with(details: LogDetails): Log {
    return new ConsoleLog({ ...this.#details, ...details });
  }

  #write(level: LogLevel, message: string, more: LogDetails | Error = {}): void {
    if (LEVELS.indexOf(level) < minLevel()) return;
    const own = more instanceof Error ? { error: more } : more;
    const details = { ...context.getStore(), ...this.#details, ...own };
    const text = isText();
    const line = text ? toText(level, message, details) : toJson(level, message, details);
    if (level === "warn" || level === "error") {
      // So that what came before is there first.
      flush();
      console.error(line);
    } else if (text) console.log(line);
    else writeSoon(line);
  }
}

/** Has `serve` log a request. This is `log.info` for what is known to need no checks, since it runs so often. */
export function logRequest(message: string, requestId: string, status: number, ms: number): void {
  if (INFO < minLevel()) return;
  if (isText()) {
    log.info(message, { status, ms });
    return;
  }
  // An id only has characters that JSON takes as they are.
  writeSoon(
    `{"time":"${now()}","level":"info","message":${JSON.stringify(message)},"requestId":"${requestId}","status":${status},"ms":${ms}}`,
  );
}

const INFO = LEVELS.indexOf("info");

let lastMs = 0;
let lastTime = "";

/** The time as text, which many messages share. */
function now(): string {
  const ms = Date.now();
  if (ms !== lastMs) {
    lastMs = ms;
    lastTime = new Date(ms).toISOString();
  }
  return lastTime;
}

/** Writing each line by itself would take longer than answering a short request. */
const FLUSH_MS = 10;
const MAX_WAITING = 200;

let waiting: string[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
process.on("exit", flush);

function writeSoon(line: string): void {
  waiting.push(line);
  if (waiting.length >= MAX_WAITING) flush();
  else timer ??= setTimeout(flush, FLUSH_MS);
}

function flush(): void {
  clearTimeout(timer);
  timer = undefined;
  if (waiting.length === 0) return;
  const lines = waiting.join("\n");
  waiting = [];
  console.log(lines);
}

/**
 * Writes to the console: text while you develop, and a line of JSON for each message otherwise. While a request
 * is answered, its messages have its `requestId`. JSON is written a few milliseconds later, many lines at once.
 * Details with names such as `password` or `token` are hidden.
 */
export const log: Log = new ConsoleLog({});

function toJson(level: LogLevel, message: string, details: LogDetails): string {
  // Details can't replace what each message has.
  const { time: _, level: __, message: ___, ...rest } = details;
  const plain = toPlain(rest, 0, new Set()) as object;
  return JSON.stringify({ time: now(), level, message, ...plain });
}

function toText(level: LogLevel, message: string, { requestId: _, ...details }: LogDetails): string {
  const time = new Date().toTimeString().slice(0, 8);
  const parts: string[] = [];
  const stacks: string[] = [];
  for (const [name, value] of Object.entries(details)) {
    if (value === undefined) continue;
    if (value instanceof Error) stacks.push(`\n${Bun.inspect(value)}`);
    else {
      const plain = SECRET.test(name) ? HIDDEN : toPlain(value, 1, new Set());
      parts.push(` ${DIM}${name}=${RESET}${typeof plain === "string" ? plain : JSON.stringify(plain)}`);
    }
  }
  return `${DIM}${time}${RESET} ${COLORS[level]}${level.padEnd(5)}${RESET} ${message}${parts.join("")}${stacks.join("")}`;
}

/** Makes something that JSON can hold of any value, so that writing a message never fails. */
function toPlain(value: unknown, depth: number, around: Set<object>): unknown {
  if (typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "bigint") return String(value);
  if (typeof value === "function" || typeof value === "symbol") return String(value).slice(0, 100);
  if (typeof value !== "object" || value === null) return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "invalid date" : value.toISOString();
  if (around.has(value)) return "[circular]";
  if (depth >= MAX_DEPTH) return "[…]";
  if (value instanceof URL) return value.href;
  if (ArrayBuffer.isView(value)) return `[${value.byteLength} bytes]`;
  around.add(value);
  try {
    if (value instanceof Error) {
      const { name, message, stack, cause, ...rest } = value;
      return toPlain({ name, message, stack, cause, ...rest }, depth, around);
    }
    if (value instanceof Set || value instanceof Map) return toPlain([...value], depth, around);
    if (Array.isArray(value)) return value.map((item) => toPlain(item, depth + 1, around));
    const entries = Object.entries(value);
    return Object.fromEntries(
      entries.map(([name, item]) => [name, SECRET.test(name) ? HIDDEN : toPlain(item, depth + 1, around)]),
    );
  } catch (error) {
    // Such as a getter that throws.
    return `[can't be shown: ${error}]`;
  } finally {
    around.delete(value);
  }
}
