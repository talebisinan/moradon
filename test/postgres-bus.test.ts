/** Needs `TEST_POSTGRES_URL`, such as `postgres://user@localhost/test`. Each cluster stands for a machine. */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { Channel, Database, PostgresBus, type RunningCluster, SqlRateLimits, serve } from "../src/index.ts";

const URL_ = process.env.TEST_POSTGRES_URL;
const MODULE = new URL("./fixtures/cluster-app.ts", import.meta.url);

async function until(isDone: () => boolean, maxMs = 5000): Promise<void> {
  const end = performance.now() + maxMs;
  while (!isDone()) {
    if (performance.now() > end) throw new Error("that took too long");
    await Bun.sleep(5);
  }
}

describe.skipIf(!URL_)("PostgresBus", () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  const databases: Database[] = [];
  const buses: PostgresBus[] = [];
  const connect = () => {
    const database = new Database(URL_!);
    databases.push(database);
    return database;
  };
  /** A channel as another process would have it. */
  const channelOf = async (name = "test") => {
    const bus = new PostgresBus(connect(), { name: "moradon_test" });
    buses.push(bus);
    const channel = new Channel<string>(name, { bus });
    await channel["~connect"]();
    return channel;
  };
  // Made in beforeAll: this body also runs when the tests are skipped, and then there is no URL.
  let admin: Database;
  beforeAll(() => {
    admin = connect();
  });

  afterAll(async () => {
    await Promise.all(buses.map((bus) => bus.stop()));
    await admin.sql`DROP TABLE IF EXISTS moradon_messages, moradon_rate_limits`;
    await Promise.all(databases.map((database) => database.stop()));
    errors.mockRestore();
  });

  test("keeps the order, whatever the size, and doesn't echo", async () => {
    const [one, two] = [await channelOf(), await channelOf()];
    const [atOne, atTwo]: [string[], string[]] = [[], []];
    one.subscribe("a", (message) => atOne.push(message));
    two.subscribe("a", (message) => atTwo.push(message));
    const sent = Array.from({ length: 500 }, (_, i) => `${i} ${"ü".repeat(i % 50 === 0 ? 20_000 : i % 7)}`);
    for (const message of sent) one.publish("a", message);
    await until(() => atTwo.length === sent.length);
    await Bun.sleep(50);
    expect(atTwo).toEqual(sent);
    expect(atOne).toEqual(sent);
  });

  test("tells channels when its connection broke, and goes on", async () => {
    const [one, two] = [await channelOf(), await channelOf()];
    const received: string[] = [];
    let missed = 0;
    two.subscribe("a", (message) => received.push(message), { onMissed: () => missed++ });
    one.publish("a", "before");
    await until(() => received.length === 1);
    await admin.sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid()`;
    await until(() => missed > 0);
    one.publish("a", "after");
    await until(() => received.length === 2);
    expect(received).toEqual(["before", "after"]);
  });

  test("counts limits together", async () => {
    const limits = [new SqlRateLimits(connect()), new SqlRateLimits(connect())];
    const hits = await Promise.all(
      Array.from({ length: 40 }, (_, i) => limits[i % 2]!.hit("login", "ada", 60_000)),
    );
    expect(hits.map(({ count }) => count).sort((a, b) => a - b)).toEqual(hits.map((_, i) => i + 1));
    expect(new Set(hits.map(({ endsAt }) => endsAt)).size).toBe(1);
    await limits[0]!.hit("short", "ada", 20);
    await Bun.sleep(30);
    expect((await limits[1]!.hit("short", "ada", 20)).count).toBe(1);
  });

  describe("between clusters", () => {
    let clusters: RunningCluster[];
    beforeAll(async () => {
      process.env.TEST_BUS = URL_;
      const start = () => serve(MODULE, { port: 0, processes: 2, signals: false });
      clusters = await Promise.all([start(), start()]);
      delete process.env.TEST_BUS;
    });
    afterAll(() => Promise.all(clusters.map((cluster) => cluster.stop())));

    test("carries a room", async () => {
      const received = clusters.map(({ url }) => {
        const messages: { text: string }[] = [];
        const socket = new WebSocket(new URL("/rooms/tea", url).href);
        socket.onmessage = ({ data }) => messages.push(JSON.parse(data));
        return messages;
      });
      await until(() => received.every((messages) => messages.length === 1));
      await fetch(new URL("/say/tea", clusters[0]!.url), { method: "POST", body: "hello" });
      await until(() => received.every((messages) => messages.length === 2));
      expect(received.map((messages) => messages[1]!.text)).toEqual(["hello", "hello"]);
    });
  });
});
