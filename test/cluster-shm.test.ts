/** Serves shared memory from several processes, which are killed and replaced under load. */
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { client } from "../src/client.ts";
import { type RunningCluster, serve } from "../src/index.ts";
import { type ShmConnection, shm } from "../src/shm/index.ts";
import type app from "./fixtures/cluster-app.ts";

const folder = mkdtempSync(join(tmpdir(), "moradon-test-"));
const path = join(folder, "app.sock");
const errors = spyOn(console, "error").mockImplementation(() => {});
let cluster: RunningCluster;
let connection: ShmConnection;

beforeAll(async () => {
  cluster = await serve(new URL("./fixtures/cluster-app.ts", import.meta.url), {
    port: 0,
    processes: 3,
    signals: false,
    shm: path,
  });
});
afterEach(() => connection.close());
afterAll(async () => {
  await cluster.stop();
  errors.mockRestore();
  rmSync(folder, { recursive: true });
});

function connect(connections: number) {
  connection = shm(path, { connections });
  return client<typeof app>(connection);
}

test("several connections use several processes", async () => {
  // A few more than there are processes, since two that connect at once may get the same one.
  const api = connect(12);
  const answers = await Promise.all(Array.from({ length: 60 }, () => api.get("/slow", { query: { ms: 5 } })));
  expect(new Set(answers.map(({ body }) => body)).size).toBe(3);
});

test("a client goes on when its process dies", async () => {
  const api = connect(1);
  const { body } = await api.get("/pid");
  const slow = api.get("/slow", { query: { ms: 5000 } });
  await Bun.sleep(20);
  process.kill(body as number, "SIGKILL");
  // Nobody knows how far the service had got with this one.
  await expect(slow).rejects.toMatchObject({ code: "DISCONNECTED" });
  const next = await api.get("/pid");
  expect(next.status).toBe(200);
  expect(next.body).not.toBe(body);
});

test("a reload loses no request, whether it takes long or not", async () => {
  const api = connect(4);
  await api.get("/pid");
  const before = cluster.processes;
  let isDone = false;
  let count = 0;
  const failures: unknown[] = [];
  const run = async (ms: number) => {
    while (!isDone) {
      try {
        const { status } = ms ? await api.get("/slow", { query: { ms } }) : await api.get("/version");
        if (status !== 200) failures.push(status);
        count++;
      } catch (error) {
        failures.push(error);
      }
    }
  };
  const runs = [0, 0, 0, 0, 0, 0, 1, 20, 100].map(run);
  await cluster.reload();
  isDone = true;
  await Promise.all(runs);
  expect(failures).toEqual([]);
  expect(count).toBeGreaterThan(1000);
  expect(cluster.processes.some((pid) => before.includes(pid))).toBe(false);
});

test("a call waits for no one once the service has stopped", async () => {
  const api = connect(1);
  await api.get("/pid");
  await cluster.stop();
  await expect(api.get("/pid")).rejects.toThrow();
});
