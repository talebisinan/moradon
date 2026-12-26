/**
 * Compares an app that `moradon build` compiled with the same app run from its code: `bun bench/build.ts [ROUNDS]`.
 * It makes a project as `moradon new` does, so it needs npm. Rounds take turns, so that whatever else the machine
 * does hits both alike. Clients need processors too, so two processes serve while requests are counted.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";

const MORADON = new URL("../src/cli/main.ts", import.meta.url).pathname;
const PORT = 3999;
const ORIGIN = `http://localhost:${PORT}`;
const WARM_UP_MS = 2500;
const MEASURE_MS = 1500;
const CONCURRENCY = 48;

const ORDER = {
  sku: "tea-earl-grey",
  quantity: 3,
  notes: ["hot", "no milk"],
  customer: { email: "ada@example.com", age: 36 },
  kind: "gift",
};
const ROUTES = `
    .post("/orders", { json: Order }, (c) => c.json(c.req.valid("json"), 201))
    .get("/health"`;
const SCHEMA = `
const Order = z.object({
  sku: z.string().min(1).max(40),
  quantity: z.number().int().min(1),
  notes: z.array(z.string()),
  customer: z.object({ email: z.email(), age: z.number() }),
  kind: z.enum(["gift", "own"]),
});
`;

const post = (body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const REQUESTS: Record<string, readonly [string, RequestInit?]> = {
  "GET that reads 100 rows": ["/api/notes"],
  "POST that Zod checks": ["/orders", post(ORDER)],
  "POST that writes a row": ["/api/notes", post({ text: "buy milk" })],
};

const project = join(await mkdtemp(join(tmpdir(), "moradon-bench-")), "shop");

async function run(...command: string[]): Promise<void> {
  const cwd = command.includes("new") ? join(project, "..") : project;
  const { exited } = Bun.spawn([process.execPath, ...command], { cwd, stdout: "ignore", stderr: "inherit" });
  if ((await exited) !== 0) throw new Error(`${command.join(" ")} failed`);
}

async function edit(file: string, change: (text: string) => string): Promise<void> {
  const path = join(project, file);
  await Bun.write(path, change(await Bun.file(path).text()));
}

/** Starts the app, and gives how long it took until the first answer. */
async function start(command: readonly string[], processes: number) {
  const begin = performance.now();
  const program = Bun.spawn([...command], {
    cwd: project,
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(PORT),
      PROCESSES: String(processes),
      LOG_LEVEL: "warn",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  while (!(await fetch(`${ORIGIN}/health`).catch(() => undefined))?.ok) await Bun.sleep(1);
  const ms = performance.now() - begin;
  const stop = async () => {
    program.kill("SIGTERM");
    await program.exited;
  };
  return { ms, pid: program.pid, stop };
}

/** The memory of a program and its processes in MB. What they share counts once. */
async function memoryOf(pid: number): Promise<number> {
  const children = (await Bun.file(`/proc/${pid}/task/${pid}/children`).text()).trim().split(" ");
  const sizes = [String(pid), ...children].filter(Boolean).map(async (id) => {
    const text = await Bun.file(`/proc/${id}/smaps_rollup`).text();
    return Number(/^Pss:\s+(\d+)/m.exec(text)![1]);
  });
  return (await Promise.all(sizes)).reduce((sum, size) => sum + size, 0) / 1000;
}

async function send([path, init]: readonly [string, RequestInit?], milliseconds: number): Promise<number> {
  let count = 0;
  const begin = performance.now();
  const client = async () => {
    while (performance.now() - begin < milliseconds) {
      const reply = await fetch(`${ORIGIN}${path}`, init);
      if (!reply.ok) throw new Error(`status ${reply.status}`);
      await reply.arrayBuffer();
      count++;
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, client));
  return (count / (performance.now() - begin)) * 1000;
}

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

try {
  await run(MORADON, "new", "shop", "--page", "react");
  await edit("src/create-app.ts", (text) =>
    text
      .replace(/^import page.*$/m, (line) => `${line}\nimport { z } from "zod";\n${SCHEMA}`)
      .replace('\n    .get("/health"', ROUTES),
  );
  await edit("src/main.ts", (text) =>
    text.replace("{ proxies: PROXIES }", "{ proxies: PROXIES, processes: Number(process.env.PROCESSES) }"),
  );
  await run(MORADON, "build");
  const fromCode = [process.execPath, "src/main.ts"];
  const programs = { "From its code": fromCode, Compiled: [join(project, "dist/shop")] };
  const results = new Map<string, Record<string, number[]>>();
  const note = (what: string, name: string, value: number) => {
    const row = results.get(what) ?? {};
    row[name] ??= [];
    row[name].push(value);
    results.set(what, row);
  };

  const rounds = Number(process.argv[2] ?? 3);
  const all = availableParallelism();
  for (let round = 0; round < rounds * 4; round++) {
    for (const [name, command] of Object.entries(programs)) {
      const app = await start(command, all);
      note(`Start of ${all} processes, ms`, name, app.ms);
      await Bun.sleep(100);
      note(`Memory of ${all} processes after the start, MB`, name, await memoryOf(app.pid));
      await app.stop();
    }
  }
  for (let round = 0; round < rounds; round++) {
    for (const [name, command] of Object.entries(programs)) {
      const app = await start(command, 2);
      for (let i = 0; i < 100; i++) await fetch(`${ORIGIN}/api/notes`, post({ text: "buy milk" }));
      for (const [what, request] of Object.entries(REQUESTS)) {
        await send(request, WARM_UP_MS);
        note(`${what}, requests/s`, name, await send(request, MEASURE_MS));
      }
      note("Memory of 2 processes after that, MB", name, await memoryOf(app.pid));
      await app.stop();
    }
  }
  const table = [...results].map(([what, row]) => ({
    "": what,
    ...Object.fromEntries(Object.entries(row).map(([name, values]) => [name, Math.round(median(values))])),
  }));
  console.table(table);
} finally {
  await rm(join(project, ".."), { recursive: true });
}
