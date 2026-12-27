import { afterAll, afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Accounts, App, type Bus, Database, GiveUpError, Jobs, type Mail } from "../src/index.ts";
import { nextTime } from "../src/jobs/schedule.ts";
import { MemoryRateLimits } from "../src/rate-limit-store.ts";

const POSTGRES_URL = process.env.TEST_POSTGRES_URL;
const TABLES =
  "moradon_jobs, moradon_schedules, moradon_test_notes, moradon_account_links, moradon_account_sessions, moradon_accounts, moradon_migrations";

const folder = mkdtempSync(join(tmpdir(), "moradon-test-"));
afterAll(() => rmSync(folder, { recursive: true }));
let count = 0;
const URLS: Record<string, () => string> = {
  SQLite: () => `sqlite://${join(folder, `${++count}.db`)}`,
  ...(POSTGRES_URL && { PostgreSQL: () => POSTGRES_URL }),
};

async function until(isDone: () => unknown, maxMs = 8000): Promise<void> {
  const end = performance.now() + maxMs;
  while (!(await isDone())) {
    if (performance.now() > end) throw new Error("that took too long");
    await Bun.sleep(10);
  }
}

describe.each(Object.keys(URLS))("jobs in %s", (kind) => {
  let url: string;
  let database: Database;
  let jobs: Jobs;
  let quiet: Mock<any>;
  /** Has all jobs be due, whatever they wait for. */
  const skipTime = () => database.sql`UPDATE moradon_jobs SET run_at = 0`;
  const rows = () => database.sql`SELECT * FROM moradon_jobs ORDER BY added_at`;

  beforeEach(async () => {
    url = URLS[kind]!();
    database = new Database(url);
    if (kind === "PostgreSQL") {
      await using cleaner = new Database(url);
      await cleaner.sql.unsafe(`DROP TABLE IF EXISTS ${TABLES}`);
    }
    jobs = new Jobs({ database });
    quiet = spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(async () => {
    await jobs.stop();
    await database.stop();
    quiet.mockRestore();
  });

  test("run soon after they are added, with their input", async () => {
    const seen: unknown[] = [];
    const greet = jobs.define(
      "greet",
      (input: { name: string }, { attempt }) => void seen.push([input, attempt]),
    );
    const clean = jobs.define("clean", (input) => void seen.push(input));
    await jobs.start();
    const start = performance.now();
    expect(await greet.add({ name: "Ada" })).toBe(true);
    await until(() => seen.length === 1);
    expect(performance.now() - start).toBeLessThan(500);
    await clean.add();
    await until(() => seen.length === 2);
    expect(seen).toEqual([[{ name: "Ada" }, 1], undefined]);
    await until(async () => (await rows()).length === 0);
  });

  test("are only there if the transaction around them is", async () => {
    const seen: number[] = [];
    const job = jobs.define("job", (n: number) => void seen.push(n));
    await jobs.start();
    const undone = database.transaction(async () => {
      await job.add(1);
      throw new Error("no");
    });
    await expect(undone).rejects.toThrow("no");
    await database.transaction(async () => {
      await job.add(2);
      await Bun.sleep(50);
      expect(seen).toEqual([]);
    });
    await until(() => seen.length > 0);
    expect(seen).toEqual([2]);
  });

  test("are tried again later when they fail, until it is enough", async () => {
    const attempts: number[] = [];
    const ids = new Set<string>();
    const job = jobs.define(
      "job",
      (_: string, { attempt, id }) => {
        attempts.push(attempt);
        ids.add(id);
        throw new Error(`no ${attempt}`);
      },
      { attempts: 3 },
    );
    await job.add("x");
    await jobs.runDue();
    const [{ run_at, error }] = (await rows()) as any;
    expect(Number(run_at) - Date.now()).toBeWithin(7_000, 12_001);
    expect(error).toBe("no 1");
    await jobs.runDue();
    expect(attempts).toEqual([1]);
    await skipTime();
    await jobs.runDue();
    expect(Number((await rows())[0].run_at) - Date.now()).toBeWithin(23_000, 36_001);
    await skipTime();
    await jobs.runDue();
    await skipTime();
    await jobs.runDue();
    expect(attempts).toEqual([1, 2, 3]);
    expect(ids.size).toBe(1);

    const [failed, ...rest] = await jobs.failed();
    expect(rest).toEqual([]);
    expect(failed).toMatchObject({ name: "job", input: "x", attempts: 3, error: "no 3" });
    expect(await jobs.retry(failed!.id)).toBe(true);
    expect(await jobs.retry(failed!.id)).toBe(false);
    await jobs.runDue();
    expect(attempts).toEqual([1, 2, 3, 1]);
  });

  test("can give up at once", async () => {
    const job = jobs.define("job", () => {
      throw new GiveUpError("no such address");
    });
    await job.add();
    await jobs.runDue();
    expect(await jobs.failed()).toMatchObject([{ attempts: 1, error: "no such address" }]);
  });

  test("wait for a delay, and exist once for each key", async () => {
    const seen: string[] = [];
    const job = jobs.define("job", (text: string) => void seen.push(text));
    const other = jobs.define("other", (text: string) => void seen.push(text));
    await job.add("later", { delaySeconds: 60 });
    expect(await job.add("first", { key: "k" })).toBe(true);
    expect(await job.add("second", { key: "k" })).toBe(false);
    expect(await other.add("other", { key: "k" })).toBe(true);
    await jobs.runDue();
    expect(seen.sort()).toEqual(["first", "other"]);
    expect(await job.add("third", { key: "k" })).toBe(true);
    await skipTime();
    await jobs.runDue();
    expect(seen.sort()).toEqual(["first", "later", "other", "third"]);
  });

  test("that take too long are stopped, and tried again", async () => {
    let reason: unknown;
    const job = jobs.define(
      "job",
      async (_: undefined, { signal }) => {
        signal.addEventListener("abort", () => (reason = signal.reason));
        await new Promise(() => {});
      },
      { timeoutSeconds: 0.05 },
    );
    await job.add(undefined);
    await jobs.runDue();
    expect(String(reason)).toContain("took too long");
    expect((await rows())[0]).toMatchObject({ attempts: 1, claim: null });
  });

  test("don't run more at once than they may", async () => {
    let [now, most, done] = [0, 0, 0];
    jobs = new Jobs({ database, concurrency: 3 });
    const job = jobs.define("job", async (_: number) => {
      most = Math.max(most, ++now);
      await Bun.sleep(5);
      now--;
      done++;
    });
    await Promise.all(Array.from({ length: 20 }, (_, i) => job.add(i)));
    await jobs.start();
    await until(() => done === 20);
    expect(most).toBe(3);
  });

  test("that are under way when the app stops can finish, or are given back", async () => {
    const seen: string[] = [];
    const quick = jobs.define("quick", async () => {
      await Bun.sleep(100);
      seen.push("done");
    });
    const slow = jobs.define("slow", async (_: undefined, { signal }) => {
      await new Promise((resolve) => signal.addEventListener("abort", resolve));
      seen.push("aborted");
    });
    await quick.add();
    await slow.add(undefined);
    await jobs.start();
    await until(async () => (await rows()).every(({ claim }) => claim !== null));
    await jobs.stop();
    expect(seen).toEqual(["done", "aborted"]);
    // It counts as if it had never started.
    const left = await rows();
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ name: "slow", attempts: 0, claim: null });
    expect(Number(left[0].run_at)).toBeLessThanOrEqual(Date.now());
  }, 10_000);

  test("on a schedule run once when it is time, also if that was missed", async () => {
    let runs = 0;
    jobs.every("report", { cron: "0 3 * * *" }, () => void runs++);
    await jobs.runDue();
    expect(runs).toBe(0);
    const nextAt = async () => Number((await database.sql`SELECT next_at FROM moradon_schedules`)[0].next_at);
    expect(await nextAt()).toBe(nextTime({ cron: "0 3 * * *" }, Date.now()));
    // As if the app hadn't run for three days.
    await database.sql`UPDATE moradon_schedules SET next_at = ${Date.now() - 3 * 86_400_000}`;
    await jobs.runDue();
    await jobs.runDue();
    expect(runs).toBe(1);
    expect(await nextAt()).toBeGreaterThan(Date.now());
  });

  test("send the emails of accounts, without a link in the database", async () => {
    const mails: Mail[] = [];
    let isDown = true;
    const mailer = {
      send: async (mail: Mail) => {
        if (isDown) throw new Error("the server for email is down");
        mails.push(mail);
      },
    };
    const accounts = new Accounts({
      database,
      jobs,
      mailer,
      origin: "http://localhost",
      rateLimits: new MemoryRateLimits(),
    });
    const app = new App().route("/", accounts.routes);
    const post = (path: string, json: unknown) =>
      app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(json),
      });
    expect((await post("/sign-up", { email: "ada@example.com" })).status).toBe(202);
    expect(JSON.parse((await rows())[0].input)).toEqual({
      kind: "choose-password",
      email: "ada@example.com",
      mayBeNew: true,
    });
    await jobs.runDue();
    expect(mails).toEqual([]);
    isDown = false;
    await skipTime();
    await jobs.runDue();
    const token = /#(\S+)/.exec(mails[0]!.text)![1];
    const reply = await post("/set-password", { token, newPassword: "correct horse battery" });
    expect(reply.status).toBe(200);
  });

  describe("in several processes", () => {
    const programs: Bun.Subprocess<"ignore", "pipe", "inherit">[] = [];
    const startProcess = async () => {
      const program = Bun.spawn(
        [process.execPath, new URL("./fixtures/jobs-main.ts", import.meta.url).pathname, url],
        { stdout: "pipe", stderr: "inherit", stdin: "ignore", env: { ...process.env, LOG_LEVEL: "error" } },
      );
      programs.push(program);
      await program.stdout.getReader().read();
      return program;
    };
    const notes = async (like: string): Promise<{ what: string; pid: number; at: number }[]> =>
      database.sql`SELECT * FROM moradon_test_notes WHERE what LIKE ${like} ORDER BY at`;

    beforeEach(async () => {
      await database.sql`CREATE TABLE moradon_test_notes (what TEXT NOT NULL, pid INTEGER NOT NULL, at BIGINT NOT NULL)`;
    });
    afterEach(async () => {
      for (const program of programs) program.kill("SIGKILL");
      await Promise.all(programs.splice(0).map(({ exited }) => exited));
    });

    test("each runs once, and so does each time of a schedule", async () => {
      const add = jobs.define("count", (_: number) => {});
      await Promise.all(Array.from({ length: 200 }, (_, i) => add.add(i)));
      const start = Date.now();
      await Promise.all([startProcess(), startProcess(), startProcess()]);
      await until(async () => (await notes("count %")).length >= 200);
      await until(() => Date.now() - start > 4_000);
      const done = await notes("count %");
      expect(new Set(done.map(({ what }) => what)).size).toBe(200);
      expect(done).toHaveLength(200);
      expect(new Set(done.map(({ pid }) => pid)).size).toBeGreaterThan(1);
      const ticks = await notes("tick");
      const seconds = (Date.now() - start) / 1000;
      expect(ticks.length).toBeWithin(1, Math.ceil(seconds) + 1);
    }, 20_000);

    test("another one takes over the jobs of one that was killed", async () => {
      const hold = jobs.define("hold", (_: undefined) => {});
      const first = await startProcess();
      await hold.add(undefined);
      await until(async () => (await notes("hold 1")).length === 1);
      first.kill("SIGKILL");
      await first.exited;
      const [row] = await rows();
      expect(Number(row.run_at) - Date.now()).toBeWithin(20_000, 30_001);
      await startProcess();
      await Bun.sleep(1_200);
      expect(await notes("hold 2")).toHaveLength(0);
      await database.sql`UPDATE moradon_jobs SET run_at = ${Date.now()} WHERE name = 'hold'`;
      await until(async () => (await notes("hold 2")).length === 1);
      await until(async () => (await rows()).every(({ name }) => name !== "hold"));
    }, 20_000);
  });
});

test("a process that has no time for a job tells the others", async () => {
  await using database = new Database("sqlite://:memory:");
  // Two buses that carry messages to each other, as those of two processes would.
  const receivers: ((topic: string, json: string) => void)[] = [];
  const busOf = (own: number, other: number): Bus => ({
    publish: (_, topic, json) => receivers[other]?.(topic, json),
    subscribe: async (_, { receive }) => {
      receivers[own] = receive;
    },
  });
  const adds = new Jobs({ database, concurrency: 0, bus: busOf(0, 1) });
  const does = new Jobs({ database, bus: busOf(1, 0) });
  const seen: number[] = [];
  const job = adds.define("job", (_: number) => {});
  does.define("job", (n: number) => void seen.push(n));
  await adds.start();
  await does.start();
  const start = performance.now();
  for (let n = 1; n <= 8; n++) {
    await Bun.sleep(30);
    await job.add(n);
    await until(() => seen.length === n);
  }
  // Looking once a second would take several of them.
  expect(performance.now() - start).toBeLessThan(1500);
  await does.stop();
});

test("listeners hear of a transaction only once it is kept", async () => {
  await using database = new Database("sqlite://:memory:");
  const heard: string[] = [];
  const hear = (what: string) => database.afterCommit(() => heard.push(what));
  hear("no transaction");
  expect(heard).toEqual(["no transaction"]);
  await database.transaction(async () => {
    hear("outer");
    await database.transaction(async () => hear("inner"));
    await database
      .transaction(async () => {
        hear("undone");
        throw new Error("no");
      })
      .catch(() => {});
    expect(heard).toHaveLength(1);
  });
  expect(heard).toEqual(["no transaction", "outer", "inner"]);
});

test("schedules know time zones, and have to make sense", () => {
  const evening = Date.UTC(2026, 9, 24, 12);
  expect(nextTime({ cron: "0 3 * * *" }, evening)).toBe(Date.UTC(2026, 9, 25, 3));
  expect(nextTime({ cron: "0 3 * * *", timeZone: "Europe/Berlin" }, evening)).toBe(Date.UTC(2026, 9, 25, 2));
  const jobs = new Jobs({ database: new Database("sqlite://:memory:") });
  expect(() => jobs.every("a", { cron: "0 0 30 2 *" }, () => {})).toThrow("never comes");
  expect(() => jobs.every("b", { cron: "often" }, () => {})).toThrow("cron");
  expect(() => jobs.every("c", { minutes: 0 }, () => {})).toThrow("more than 0");
  jobs.define("d", () => {});
  expect(() => jobs.define("d", () => {})).toThrow('already is a job "d"');
});
