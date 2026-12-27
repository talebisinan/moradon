/**
 * Measures how small requests fare beside heavy ones, with the heavy work in the handler and in `Threads`:
 * `bun bench/threads.ts [ROUNDS]`. The server is one process, apart from the clients.
 */
import { App, serve, Threads } from "../src/index.ts";
import type * as Work from "./work.ts";
import { compute } from "./work.ts";

const WORK_MS = 20;
const HEAVY_CLIENTS = 4;
const SMALL_CLIENTS = 8;
const WARM_UP_MS = 500;
const MEASURE_MS = 2000;

async function serveAll(): Promise<void> {
  const threads = new Threads<typeof Work>(new URL("./work.ts", import.meta.url), { threads: HEAVY_CLIENTS });
  const app = new App()
    .with(threads)
    .get("/small", (c) => c.json({ id: 1 }))
    .get("/handler", (c) => c.json(compute(WORK_MS)))
    .get("/threads", async (c) => c.json(await threads.run("compute", [WORK_MS])));
  const { url } = await serve(app, { port: 0, logRequests: false });
  console.error(url.origin);
}

interface Result {
  readonly small: number;
  readonly median: number;
  readonly heavy: number;
}

async function measure(origin: string, heavyPath: string): Promise<Result> {
  const from = performance.now() + WARM_UP_MS;
  const to = from + MEASURE_MS;
  const callUntilEnd = async (path: string, times: number[]) => {
    while (performance.now() < to) {
      const start = performance.now();
      const reply = await fetch(origin + path);
      if (!reply.ok) throw new Error(`status ${reply.status}`);
      await reply.arrayBuffer();
      if (start >= from) times.push(performance.now() - start);
    }
  };
  const small: number[] = [];
  const heavy: number[] = [];
  await Promise.all([
    ...Array.from({ length: HEAVY_CLIENTS }, () => callUntilEnd(heavyPath, heavy)),
    ...Array.from({ length: SMALL_CLIENTS }, () => callUntilEnd("/small", small)),
  ]);
  const perSecond = (times: number[]) => (times.length / MEASURE_MS) * 1000;
  return { small: perSecond(small), median: median(small), heavy: perSecond(heavy) };
}

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

async function measureAll(rounds: number): Promise<void> {
  const server = Bun.spawn([process.execPath, import.meta.path, "serve"], {
    env: { ...process.env, NODE_ENV: "production" },
    stdout: "ignore",
    stderr: "pipe",
  });
  try {
    const { value } = await server.stderr.getReader().read();
    const origin = new TextDecoder().decode(value).trim();
    const results: Record<string, Result[]> = { "/handler": [], "/threads": [] };
    for (let round = 0; round < rounds; round++) {
      for (const [path, all] of Object.entries(results)) all.push(await measure(origin, path));
    }
    console.table(
      Object.fromEntries(
        Object.entries(results).map(([path, all]) => [
          path,
          {
            "small requests/s": Math.round(median(all.map(({ small }) => small))),
            "median of a small one, ms": Number(median(all.map((result) => result.median)).toFixed(2)),
            "heavy requests/s": Math.round(median(all.map(({ heavy }) => heavy))),
          },
        ]),
      ),
    );
  } finally {
    server.kill();
  }
}

if (process.argv[2] === "serve") await serveAll();
else await measureAll(Number(process.argv[2] ?? 3));
