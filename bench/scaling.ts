/**
 * Measures what more processes bring: `bun bench/scaling.ts [ROUNDS]`. The clients are in this process, so they
 * need a processor of their own. Rounds go through all the cases in turn.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Connection, http, type ServiceRequest } from "../src/client.ts";
import { type RunningCluster, serve } from "../src/index.ts";
import { shm } from "../src/shm/index.ts";

const PROCESSES = [1, 2, 4, 8];
const CONNECTIONS = 48;
const CONCURRENCY = 48;
const WARM_UP_MS = 300;
const MEASURE_MS = 700;
const ROOM_MESSAGES = 500;

const APP = new URL("./scaling-app.ts", import.meta.url);
const path = join(tmpdir(), `moradon-scaling-${process.pid}.sock`);

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

async function requestsPerSecond(connection: Connection, target: string): Promise<number> {
  const request: ServiceRequest = { method: "GET", target, headers: [], body: null, timeoutMs: 30_000 };
  const callFor = async (milliseconds: number) => {
    let count = 0;
    const start = performance.now();
    const client = async () => {
      while (performance.now() - start < milliseconds) {
        const { status } = await connection.send(request);
        if (status !== 200) throw new Error(`status ${status}`);
        count++;
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, client));
    return (count / (performance.now() - start)) * 1000;
  };
  await callFor(WARM_UP_MS);
  return callFor(MEASURE_MS);
}

/** Resolves once the server has said which process the socket is in. */
async function enter(url: URL): Promise<{ socket: WebSocket; pid: number }> {
  const socket = new WebSocket(new URL("/room", url).href);
  const { data } = await new Promise<MessageEvent>((resolve, reject) => {
    socket.addEventListener("message", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  return { socket, pid: JSON.parse(data) };
}

/** The microseconds that messages take from one browser to another, in the same process or in different ones. */
async function roomLatency({ url }: RunningCluster, isSameProcess: boolean): Promise<number> {
  const sender = await enter(url);
  let receiver = await enter(url);
  while ((receiver.pid === sender.pid) !== isSameProcess) {
    receiver.socket.close();
    receiver = await enter(url);
  }
  const latencies: number[] = [];
  for (let i = 0; i < ROOM_MESSAGES; i++) {
    const { promise, resolve } = Promise.withResolvers<void>();
    receiver.socket.addEventListener("message", () => resolve(), { once: true });
    const start = Bun.nanoseconds();
    sender.socket.send("0");
    await promise;
    latencies.push((Bun.nanoseconds() - start) / 1000);
  }
  sender.socket.close();
  receiver.socket.close();
  return median(latencies);
}

const results = new Map<string, number[]>();
const note = (name: string, value: number) => results.set(name, [...(results.get(name) ?? []), value]);

for (let round = 0; round < Number(process.argv[2] ?? 3); round++) {
  for (const processes of PROCESSES) {
    await using server = await serve(APP, {
      port: 0,
      shm: path,
      processes,
      signals: false,
      logRequests: false,
    });
    using memory = shm(path, { connections: CONNECTIONS });
    const web = http(server.url.origin);
    for (const target of ["/short", "/work"]) {
      note(`${target} over HTTP, ${processes} processes, requests/s`, await requestsPerSecond(web, target));
      note(`${target} over shm, ${processes} processes, requests/s`, await requestsPerSecond(memory, target));
    }
    if (processes === 1) continue;
    note(`room in one process, ${processes} processes, µs`, await roomLatency(server, true));
    note(`room across, ${processes} processes, µs`, await roomLatency(server, false));
  }
}
for (const name of [...results.keys()].sort()) console.log(name, Math.round(median(results.get(name)!)));
