/**
 * Compares frameworks and connections: `bun bench/bench.ts [ROUNDS]`. The server is a process of its own. Rounds
 * go through all the cases in turn, so that whatever else the machine does hits them alike.
 */
import { serve } from "shm-transport";
import { type Connection, http, type ServiceRequest } from "../src/client.ts";
import { shm } from "../src/shm/index.ts";
import { FETCHES, SERVICES } from "./apps.ts";

const WARM_UP_MS = 200;
const MEASURE_MS = 500;
const CONCURRENCY = 32;
/** Longer than shared memory polls before it sleeps. */
const PAUSE_MS = 1;

const JSON_BODY = JSON.stringify({ sku: "tea-earl-grey", quantity: 3, notes: ["hot", "no milk"] });
const REQUESTS: Record<string, ServiceRequest> = {
  "GET with a parameter": { method: "GET", target: "/users/42", headers: [], body: null, timeoutMs: 30_000 },
  "POST with checked JSON": {
    method: "POST",
    target: "/orders",
    headers: [["content-type", "application/json"]],
    body: JSON_BODY,
    timeoutMs: 30_000,
  },
};

interface Result {
  readonly p50: number;
  readonly p99: number;
  /** The median of calls with a pause before each. */
  readonly afterPause: number;
  readonly perSecond: number;
}

async function serveAll(): Promise<void> {
  const ports = Object.entries(FETCHES).map(([name, fetch]) => [name, Bun.serve({ port: 0, fetch }).port]);
  for (const [name, service] of Object.entries(SERVICES)) await serve({ path: socketOf(name), ...service });
  console.log(JSON.stringify(Object.fromEntries(ports)));
}

const socketOf = (name: string) => `${process.env.BENCH_FOLDER}/${name}.sock`;

async function call(connection: Connection, request: ServiceRequest): Promise<void> {
  const { status, body } = await connection.send(request);
  if (status >= 300) throw new Error(`status ${status}: ${body}`);
  JSON.parse(body as string);
}

async function measure(connection: Connection, request: ServiceRequest): Promise<Result> {
  const latencies: number[] = [];
  const callFor = async (milliseconds: number, note: (nanoseconds: number) => void) => {
    const end = performance.now() + milliseconds;
    while (performance.now() < end) {
      const start = Bun.nanoseconds();
      await call(connection, request);
      note(Bun.nanoseconds() - start);
    }
  };
  await callFor(WARM_UP_MS, () => {});
  await callFor(MEASURE_MS, (nanoseconds) => latencies.push(nanoseconds));
  const afterPause: number[] = [];
  const end = performance.now() + MEASURE_MS;
  while (performance.now() < end) {
    await Bun.sleep(PAUSE_MS);
    const start = Bun.nanoseconds();
    await call(connection, request);
    afterPause.push(Bun.nanoseconds() - start);
  }
  let count = 0;
  const start = performance.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, () => callFor(MEASURE_MS, () => count++)));
  const perSecond = (count / (performance.now() - start)) * 1000;
  latencies.sort((a, b) => a - b);
  const at = (share: number) => latencies[Math.floor(latencies.length * share)]! / 1000;
  return { p50: at(0.5), p99: at(0.99), afterPause: median(afterPause) / 1000, perSecond };
}

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

async function measureAll(rounds: number): Promise<void> {
  const folder = (await Bun.$`mktemp -d`.text()).trim();
  const server = Bun.spawn([process.execPath, import.meta.path, "serve"], {
    env: { ...process.env, BENCH_FOLDER: folder },
    stdout: "pipe",
  });
  const { value } = await server.stdout.getReader().read();
  const ports: Record<string, number> = JSON.parse(new TextDecoder().decode(value));
  const connections: Record<string, Connection> = {};
  for (const [name, fetch] of Object.entries(FETCHES)) {
    connections[`${name}, direct call`] = http("http://localhost", fetch);
    connections[`${name}, HTTP`] = http(`http://localhost:${ports[name]}`);
  }
  for (const name of Object.keys(SERVICES))
    connections[`${name}, shared memory`] = shm(`${folder}/${name}.sock`);

  const results = new Map<string, Result[]>();
  for (let round = 0; round < rounds; round++) {
    for (const [requestName, request] of Object.entries(REQUESTS)) {
      const cases = Object.entries(connections);
      // Each round starts with another one, since the first has it harder.
      const order = [...cases.slice(round % cases.length), ...cases.slice(0, round % cases.length)];
      for (const [name, connection] of order) {
        const key = `${requestName} | ${name}`;
        results.set(key, [...(results.get(key) ?? []), await measure(connection, request)]);
      }
    }
  }
  console.log(
    "| Request | Case | p50 | p99 | p50 after a pause | 32 at once, requests/s | lowest to highest |\n|---|---|---|---|---|---|---|",
  );
  for (const [key, runs] of results) {
    const of = (name: keyof Result) => median(runs.map((run) => run[name]));
    const thousands = (value: number) => `${Math.round(value / 1000)}k`;
    const rates = runs.map((run) => run.perSecond);
    console.log(
      `| ${key} | ${of("p50").toFixed(1)} µs | ${of("p99").toFixed(1)} µs | ${of("afterPause").toFixed(1)} µs | ${thousands(of("perSecond"))} | ${thousands(Math.min(...rates))} to ${thousands(Math.max(...rates))} |`,
    );
  }
  server.kill();
  await Bun.$`rm -r ${folder}`;
  process.exit();
}

if (process.argv[2] === "serve") await serveAll();
else await measureAll(Number(process.argv[2] ?? 3));
