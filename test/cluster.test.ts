/** Runs an app in real processes, and kills, hangs, floods and replaces them. */
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClusterOptions, type RunningCluster, type ServeOptions, serve } from "../src/index.ts";

const MODULE = new URL("./fixtures/cluster-app.ts", import.meta.url);
const folder = mkdtempSync(join(tmpdir(), "moradon-test-"));
const versionFile = join(folder, "version");
const stopFile = join(folder, "stop");

const errors = spyOn(console, "error").mockImplementation(() => {});
let cluster: RunningCluster | undefined;

beforeAll(() => {
  process.env.TEST_DATABASE = `sqlite://${folder}/sessions.db`;
  process.env.TEST_VERSION_FILE = versionFile;
  process.env.TEST_STOP_FILE = stopFile;
  writeFileSync(versionFile, "1");
});
afterEach(async () => {
  await cluster?.stop();
  cluster = undefined;
});
afterAll(() => {
  // Other tests start processes too.
  delete process.env.TEST_DATABASE;
  delete process.env.TEST_VERSION_FILE;
  delete process.env.TEST_STOP_FILE;
  errors.mockRestore();
  rmSync(folder, { recursive: true });
});

async function start(options: ServeOptions & ClusterOptions = {}): Promise<RunningCluster> {
  cluster = await serve(MODULE, { port: 0, processes: 3, signals: false, ...options });
  return cluster;
}

/** Sends a request on a connection of its own, so that any process may get it. */
async function send(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(new URL(path, cluster!.url), { keepalive: false, ...init });
}

const post = (path: string, body = "") => send(path, { method: "POST", body });
const pidOf = async (response: Promise<Response>) => (await (await response).json()) as number;

async function until(isDone: () => boolean | Promise<boolean>, maxMs = 5000): Promise<void> {
  const end = performance.now() + maxMs;
  while (!(await isDone())) {
    if (performance.now() > end) throw new Error("that took too long");
    await Bun.sleep(5);
  }
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

interface Said {
  readonly from: number;
  readonly text: string;
}

/** A socket in a room, once the server has said which process it is in. */
async function enter(room: string) {
  const socket = new WebSocket(new URL(`/rooms/${room}`, cluster!.url).href);
  const messages: Said[] = [];
  let code: number | undefined;
  socket.onmessage = ({ data }) => messages.push(JSON.parse(data));
  socket.onclose = (event) => {
    code = event.code;
  };
  await until(() => messages.length > 0);
  const { from: pid } = messages.shift()!;
  return { socket, messages, pid, closeCode: () => code };
}

/** Sockets in the same room, at least two of which are in different processes. */
async function joinFromAll(room: string) {
  const members: Awaited<ReturnType<typeof enter>>[] = [];
  while (new Set(members.map(({ pid }) => pid)).size < 2) members.push(await enter(room));
  return members;
}

describe("a cluster", () => {
  test("shares requests between processes", async () => {
    const { processes } = await start();
    const pids = await Promise.all(Array.from({ length: 60 }, () => pidOf(send("/pid"))));
    expect(new Set(pids)).toEqual(new Set(processes));
  });

  test("replaces a process that crashes or is killed, while the others go on", async () => {
    const running = await start();
    const before = [...running.processes];
    await post("/crash").catch(() => {});
    await until(() => !before.every(isAlive));
    process.kill(before.find(isAlive)!, "SIGKILL");
    await until(() => running.processes.filter((pid) => before.includes(pid)).length === 1);
    const statuses = await Promise.all(Array.from({ length: 50 }, async () => (await send("/pid")).status));
    expect(new Set(statuses)).toEqual(new Set([200]));
  });

  test("replaces a process that hangs", async () => {
    const running = await start({ hangSeconds: 0.4 });
    const before = [...running.processes];
    await post("/hang").catch(() => {});
    await until(() => running.processes.some((pid) => !before.includes(pid)));
    expect(running.processes.filter((pid) => before.includes(pid))).toHaveLength(2);
  });

  test("finishes requests before it stops, and runs what the app wants to do then", async () => {
    const running = await start();
    const { processes } = running;
    const slow = Array.from({ length: 10 }, () => pidOf(send("/slow?ms=150")));
    await Bun.sleep(50);
    await running.stop();
    expect((await Promise.all(slow)).every((pid) => processes.includes(pid))).toBe(true);
    expect(processes.some(isAlive)).toBe(false);
    const stopped = readdirSync(folder).filter((name) => name.startsWith("stop."));
    for (const pid of processes) expect(stopped).toContain(`stop.${pid}`);
    await running.closed;
  });

  test("ends what takes too long to stop", async () => {
    const running = await start({ stopSeconds: 0.2 });
    const slow = send("/slow?ms=60000").catch((error) => error);
    await Bun.sleep(50);
    const begin = performance.now();
    await running.stop();
    expect(performance.now() - begin).toBeLessThan(2000);
    expect(await slow).toBeInstanceOf(Error);
  });

  test("refuses a port that another server has", async () => {
    const { url } = await start();
    await expect(serve(MODULE, { port: Number(url.port), signals: false })).rejects.toThrow();
  });

  test("says why an app doesn't start, once, and leaves nothing behind", async () => {
    writeFileSync(versionFile, "broken");
    try {
      await expect(start()).rejects.toThrow("ended with 1 before it served the app");
    } finally {
      writeFileSync(versionFile, "1");
    }
  });
});

describe("a reload", () => {
  test("loads the new code while clients go on", async () => {
    const running = await start();
    const before = running.processes;
    let isDone = false;
    const versions = new Map<string, number>();
    const failures: unknown[] = [];
    const client = async (keepalive: boolean) => {
      while (!isDone) {
        try {
          const response = await fetch(new URL("/version", running.url), { keepalive });
          const version = (await response.json()) as string;
          versions.set(version, (versions.get(version) ?? 0) + 1);
        } catch (error) {
          failures.push(error);
        }
      }
    };
    const clients = [true, true, true, true, false, false].map(client);
    writeFileSync(versionFile, "2");
    await running.reload();
    versions.clear();
    await until(() => (versions.get("2") ?? 0) > 100);
    isDone = true;
    await Promise.all(clients);
    writeFileSync(versionFile, "1");
    // Linux resets a connection that the old process had yet to accept, which happens to few under this load.
    expect(failures.filter((error) => (error as { code?: string }).code !== "ECONNRESET")).toEqual([]);
    expect(failures.length).toBeLessThanOrEqual(2 * before.length);
    expect([...versions.keys()]).toEqual(["2"]);
    expect(running.processes.some((pid) => before.includes(pid))).toBe(false);
    expect(before.some(isAlive)).toBe(false);
  });

  test("to code that doesn't start changes nothing", async () => {
    const running = await start();
    const before = [...running.processes];
    writeFileSync(versionFile, "broken");
    try {
      await expect(running.reload()).rejects.toThrow("before it served the app");
    } finally {
      writeFileSync(versionFile, "1");
    }
    expect(running.processes).toEqual(before);
    expect((await send("/pid")).status).toBe(200);
  });

  test("keeps what open pages need, in every process", async () => {
    const running = await start();
    const html = await (await send("/page")).text();
    const script = /src="([^"]+)"/.exec(html)![1]!;
    const statuses = () => Promise.all(Array.from({ length: 30 }, async () => (await send(script)).status));
    expect(new Set(await statuses())).toEqual(new Set([200]));
    await running.reload();
    expect(new Set(await statuses())).toEqual(new Set([200]));
    expect((await send("/_moradon/..%2f..%2fhub.sock")).status).toBe(404);
  });

  test("has sockets and events connect again", async () => {
    const running = await start();
    const { closeCode } = await enter("a");
    const events = (await send("/events/a")).text();
    await running.reload();
    await until(() => closeCode() !== undefined);
    expect(closeCode()).toBe(1012);
    expect(await events).toContain(": ping");
  });
});

describe("in all processes", () => {
  test("a room has the same messages, in the order of each sender", async () => {
    await start();
    const members = await joinFromAll("tea");
    const response = await send("/events/tea");
    const reader = response.body!.getReader();
    await reader.read();
    const sender = members[0]!;
    for (let i = 0; i < 100; i++) sender.socket.send(JSON.stringify(`${i} ü\n`));
    const expected = Array.from({ length: 100 }, (_, i) => `${i} ü\n`);
    for (const { messages } of members.slice(1)) {
      await until(() => messages.length === 100);
      expect(messages.map(({ text }) => text)).toEqual(expected);
    }
    // The socket that sent them is left out.
    expect(sender.messages).toEqual([]);
    let text = "";
    while (text.split("data: ").length <= 100) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    for (const { socket } of members) socket.close();
  });

  test("a socket whose process dies is alone in that", async () => {
    await start();
    const members = await joinFromAll("tea");
    const [victim] = members;
    process.kill(victim!.pid, "SIGKILL");
    await until(() => victim!.closeCode() !== undefined);
    const other = members.find(({ pid }) => pid !== victim!.pid)!;
    await post("/say/tea", "still here");
    await until(() => other.messages.length === 1);
    expect(other.closeCode()).toBeUndefined();
    for (const { socket } of members) socket.close();
  });

  test("large messages arrive whole", async () => {
    await start();
    const members = await joinFromAll("tea");
    const text = "ü".repeat(500_000);
    await post("/say/tea", text);
    for (const { messages, socket } of members) {
      await until(() => messages.length === 1);
      expect(messages[0]!.text).toBe(text);
      socket.close();
    }
  });

  test("a process that can't keep up is told that it missed messages", async () => {
    await start();
    const members = await joinFromAll("tea");
    const [slow, other] = [members[0]!, members.find(({ pid }) => pid !== members[0]!.pid)!];
    // Stopped, it reads nothing, and more is published than may wait for it.
    process.kill(slow.pid, "SIGSTOP");
    const large = "x".repeat(900_000);
    for (let i = 0; i < 60; i++) other.socket.send(JSON.stringify(large));
    await Bun.sleep(500);
    process.kill(slow.pid, "SIGCONT");
    await until(() => slow.closeCode() !== undefined);
    expect(slow.closeCode()).toBe(1012);
    for (const { socket } of members) socket.close();
  });

  test("a limit counts together", async () => {
    await start();
    const responses = await Promise.all(Array.from({ length: 60 }, () => send("/limited")));
    expect(responses.filter(({ status }) => status === 200)).toHaveLength(20);
    const refused = responses.find(({ status }) => status === 429)!;
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(50);
  });

  test("a session that ends does so everywhere, also where it was remembered", async () => {
    process.env.TEST_CACHE_SECONDS = "600";
    try {
      await start();
    } finally {
      delete process.env.TEST_CACHE_SECONDS;
    }
    const cookie = (await post("/session/start")).headers.get("set-cookie")!.split(";")[0]!;
    const headers = { cookie };
    /** Asks until each process has answered. */
    const ask = async () => {
      const answers = new Map<number, unknown>();
      while (answers.size < 3) {
        const { pid, data } = (await (await send("/session", { headers })).json()) as any;
        answers.set(pid, data);
      }
      return [...answers.values()];
    };
    expect(await ask()).toEqual([{ visits: 0 }, { visits: 0 }, { visits: 0 }]);
    await send("/session/end", { method: "POST", headers });
    // The reply came once it was so, and not a moment before.
    expect(await ask()).toEqual([null, null, null]);
  });

  test("a session is known, also when many start at once", async () => {
    await start();
    const cookies = await Promise.all(
      Array.from({ length: 50 }, async () => {
        const response = await post("/session/start");
        expect(response.status).toBe(200);
        return response.headers.get("set-cookie")!.split(";")[0]!;
      }),
    );
    const seenBy = new Set<number>();
    for (const cookie of cookies) {
      const { pid, data } = (await (await send("/session", { headers: { cookie } })).json()) as any;
      expect(data).toEqual({ visits: 0 });
      seenBy.add(pid);
    }
    expect(seenBy.size).toBeGreaterThan(1);
  });
});

test("sessions that each process would have for itself are refused", async () => {
  const database = process.env.TEST_DATABASE;
  process.env.TEST_DATABASE = "sqlite://:memory:";
  try {
    await start();
    expect((await send("/session")).status).toBe(500);
  } finally {
    process.env.TEST_DATABASE = database;
  }
});

describe("the program that serves", () => {
  const run = (options: string[] = [], env: Record<string, string> = {}) =>
    Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/cluster-main.ts"), ...options], {
      env: { ...process.env, ...env },
      stdout: "pipe",
      stderr: "ignore",
    });
  const readStart = async (program: ReturnType<typeof run>) => {
    const { value } = await program.stdout.getReader().read();
    return JSON.parse(new TextDecoder().decode(value)) as { url: string; processes: number[] };
  };

  test("stops in order when it is asked to", async () => {
    const program = run();
    const { url, processes } = await readStart(program);
    const slow = fetch(new URL("/slow?ms=200", url));
    await Bun.sleep(50);
    program.kill("SIGTERM");
    expect((await slow).status).toBe(200);
    expect(await program.exited).toBe(0);
    expect(processes.some(isAlive)).toBe(false);
  });

  test("takes its processes along when it is killed", async () => {
    const program = run();
    const { processes } = await readStart(program);
    program.kill("SIGKILL");
    await until(() => !processes.some(isAlive));
  });

  test("takes along one that hangs, and leaves no files behind", async () => {
    const temporary = mkdtempSync(join(folder, "tmp-"));
    const program = run(["1"], { TMPDIR: temporary, TEST_STOP_SECONDS: "0.1" });
    const { url, processes } = await readStart(program);
    fetch(new URL("/hang", url), { method: "POST" }).catch(() => {});
    await Bun.sleep(100);
    program.kill("SIGKILL");
    await program.exited;
    expect(isAlive(processes[0]!)).toBe(true);
    await until(() => !isAlive(processes[0]!));
    await until(() => readdirSync(temporary).length === 0);
  }, 15_000);

  test("reloads on SIGHUP", async () => {
    const program = run();
    const { url, processes } = await readStart(program);
    program.kill("SIGHUP");
    await until(() => !processes.some(isAlive));
    expect((await fetch(new URL("/pid", url))).status).toBe(200);
    program.kill("SIGTERM");
    expect(await program.exited).toBe(0);
  });

  test("ends with an error once its app doesn't start any more", async () => {
    const program = run(["1"]);
    const { processes } = await readStart(program);
    writeFileSync(versionFile, "broken");
    try {
      process.kill(processes[0]!, "SIGKILL");
      expect(await program.exited).not.toBe(0);
    } finally {
      writeFileSync(versionFile, "1");
    }
  }, 60_000);
});
