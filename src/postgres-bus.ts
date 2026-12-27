import { type Bus, type BusSubscriber, BusSubscribers } from "./bus.ts";
import { CleanUpSchedule } from "./clean-up-schedule.ts";
import type { Database } from "./database/database.ts";
import { log } from "./log.ts";
import type { Resource } from "./resource.ts";

/** PostgreSQL refuses a notification of 8000 bytes or more. */
const MAX_PAYLOAD_BYTES = 7_900;

/** How much may wait while the database can't be reached, before messages are lost. */
const MAX_WAITING = 10_000;
const FIRST_RETRY_MS = 100;
const LAST_RETRY_MS = 5_000;

/** For how long to keep messages that are too large for a notification. */
const KEEP_SECONDS = 300;
const CLEAN_UP_MS = 60_000;
const MAX_KNOWN_SENDERS = 1_000;

type Entry = readonly [channel: string, topic: string, json: string];

/** Messages that go out together, or the id of the row that has them. `sender` counts its batches in `n`. */
type Batch = { readonly sender: string; readonly n: number } & (
  | { readonly entries: readonly Entry[] }
  | { readonly row: string }
);

export interface PostgresBusOptions {
  /** Tells apart apps that share a database. */
  readonly name?: string;
}

/**
 * Carries the messages of channels through PostgreSQL, to processes on any machine:
 * `app.with(new PostgresBus(database))`. All channels of the app use it then, also those of jobs and accounts.
 * Outside of an app, or for a single channel, there is `new Channel("rooms", { bus })`.
 *
 * Messages that are too large for a notification go through a table `moradon_messages`, which this makes. While the
 * database can't be reached messages wait, up to a limit. Where some are lost all the same, the numbers of the
 * batches show it, and the channels are told.
 */
export class PostgresBus implements Bus, Resource {
  readonly uses: readonly Resource[];
  readonly channelBus = this;
  readonly #sql: Bun.SQL;
  readonly #name: string;
  readonly #sender = crypto.randomUUID();
  readonly #subscribers = new BusSubscribers();
  /** The last batch of each sender that arrived. */
  readonly #lastBatches = new Map<string, number>();
  #waiting: Entry[] = [];
  #isSending = false;
  #lastBatch = 0;
  /** Resolves once this has read all that has arrived, one after the other to keep the order. */
  #reading: Promise<void> = Promise.resolve();
  #listening: Promise<Bun.SQL.ListenSubscription> | undefined;
  #table: Promise<unknown> | undefined;
  readonly #cleanUps = new CleanUpSchedule(CLEAN_UP_MS);
  #isClosed = false;

  constructor(database: Database, options: PostgresBusOptions = {}) {
    if (database.adapter !== "postgres") throw new TypeError("a PostgresBus needs PostgreSQL");
    this.uses = [database];
    this.#sql = database.connection;
    this.#name = options.name ?? "moradon";
  }

  publish(channel: string, topic: string, json: string): void {
    if (this.#isClosed) throw new Error("the bus is closed");
    if (this.#waiting.length >= MAX_WAITING) {
      // The gap in the numbers tells the others.
      this.#waiting = [];
      this.#lastBatch++;
      log.error(`PostgreSQL doesn't keep up, so ${MAX_WAITING} messages of channels are lost`);
    }
    this.#waiting.push([channel, topic, json]);
    if (!this.#isSending) void this.#send();
  }

  async subscribe(channel: string, subscriber: BusSubscriber): Promise<void> {
    this.#subscribers.add(channel, subscriber);
    this.#listening ??= this.#listen().catch((error) => {
      this.#listening = undefined;
      throw error;
    });
    await this.#listening;
  }

  /** Sends what waits, if the database can be reached, and stops listening. It doesn't close the database. */
  async stop(): Promise<void> {
    this.#isClosed = true;
    while (this.#isSending) await Bun.sleep(5);
    await (await this.#listening)?.unlisten();
  }

  #listen(): Promise<Bun.SQL.ListenSubscription> {
    let isFirst = true;
    const onListen = () => {
      // After a break, nobody knows what was sent in the meantime.
      if (!isFirst) this.#subscribers.missed();
      isFirst = false;
    };
    return this.#sql.listen(this.#name, (payload) => this.#receive(payload), onListen);
  }

  /** Sends one batch after the other. What comes in the meantime makes the next one. */
  async #send(): Promise<void> {
    this.#isSending = true;
    while (this.#waiting.length > 0) {
      const entries = this.#takeEntries();
      const n = ++this.#lastBatch;
      await this.#sendBatch(entries, n);
    }
    this.#isSending = false;
  }

  /** Takes as many entries as fit into a notification, and at least one. */
  #takeEntries(): readonly Entry[] {
    let bytes = 200;
    let count = 0;
    for (const entry of this.#waiting) {
      bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (count > 0 && bytes > MAX_PAYLOAD_BYTES) break;
      count++;
    }
    return this.#waiting.splice(0, count);
  }

  /** Tries until it works, or until the bus closes. Receivers ignore a batch that arrives twice. */
  async #sendBatch(entries: readonly Entry[], n: number): Promise<void> {
    for (let retries = 0; ; retries++) {
      try {
        const batch: Batch = { sender: this.#sender, n, entries };
        const payload = JSON.stringify(batch);
        if (Buffer.byteLength(payload) <= MAX_PAYLOAD_BYTES) await this.#sql.notify(this.#name, payload);
        else await this.#sendRow(entries, n);
        return;
      } catch (error) {
        if (retries === 0) log.error("messages of channels wait for PostgreSQL", { error });
        if (this.#isClosed) return;
        await Bun.sleep(Math.min(FIRST_RETRY_MS * 2 ** retries, LAST_RETRY_MS));
      }
    }
  }

  async #sendRow(entries: readonly Entry[], n: number): Promise<void> {
    await this.#createTable();
    const row = crypto.randomUUID();
    const batch: Batch = { sender: this.#sender, n, row };
    await this.#sql.begin(async (sql) => {
      await sql`INSERT INTO moradon_messages (id, entries) VALUES (${row}, ${JSON.stringify(entries)})`;
      await sql.notify(this.#name, JSON.stringify(batch));
    });
    if (!this.#cleanUps.takeIfDue()) return;
    await this
      .#sql`DELETE FROM moradon_messages WHERE created_at < now() - make_interval(secs => ${KEEP_SECONDS})`;
  }

  #createTable(): Promise<unknown> {
    const create = async () => {
      // Without the lock, two processes that do this at once can fail.
      await this.#sql.begin(async (sql) => {
        await sql`SELECT pg_advisory_xact_lock(hashtext('moradon_messages'))`;
        await sql`
          CREATE UNLOGGED TABLE IF NOT EXISTS moradon_messages
            (id TEXT PRIMARY KEY, entries TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
      });
    };
    this.#table ??= create().catch((error) => {
      this.#table = undefined;
      throw error;
    });
    return this.#table;
  }

  #receive(payload: string): void {
    this.#reading = this.#reading
      .then(() => this.#read(payload))
      .catch((error) => {
        log.error("messages of channels weren't read", { error });
        this.#subscribers.missed();
      });
  }

  async #read(payload: string): Promise<void> {
    const batch: Batch = JSON.parse(payload);
    const { sender, n } = batch;
    if (sender === this.#sender) return;
    const last = this.#lastBatches.get(sender);
    if (last !== undefined && n <= last) return;
    // At the end, so that the first ones are those that have been silent for longest.
    this.#lastBatches.delete(sender);
    this.#lastBatches.set(sender, n);
    if (this.#lastBatches.size > MAX_KNOWN_SENDERS) {
      this.#lastBatches.delete(this.#lastBatches.keys().next().value!);
    }
    if (last !== undefined && n !== last + 1) this.#subscribers.missed();
    const entries = "entries" in batch ? batch.entries : await this.#readRow(batch.row);
    for (const [channel, topic, json] of entries) this.#subscribers.receive(channel, topic, json);
  }

  async #readRow(id: string): Promise<readonly Entry[]> {
    const [row] = await this.#sql`SELECT entries FROM moradon_messages WHERE id = ${id}`;
    if (!row) throw new Error("a large message of a channel was deleted before it was read");
    return JSON.parse(row.entries);
  }
}
