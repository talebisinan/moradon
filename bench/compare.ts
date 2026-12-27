/**
 * Compares two versions of Moradon with Hono, Elysia and a bare `floor`:
 * `bun bench/compare.ts BEFORE_FOLDER AFTER_FOLDER [ROUNDS] [--group main|held-out|all]`. Each folder has a `src/`.
 * The client is BEFORE's for everybody, the server is a process of its own, and the apps take turns at being first.
 */
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Elysia } from "elysia";
import { Hono } from "hono";
import { validator } from "hono/validator";
import { z } from "zod";
import type { Connection, ServiceRequest } from "../src/client.ts";

const WARM_UP_MS = 200;
/**
 * A round measures the apps in many short slices that take turns, each this long for the time and again for the
 * rate, so that a busy machine hits them alike.
 */
const SLICES = 10;
const SLICE_MS = 50;
/** After another app had its turn. */
const SETTLE_MS = 10;
/** Each case runs this long once before anything counts, so that the client has seen all of them. */
const PRIME_MS = 50;
const CONCURRENCY = 32;
/** A difference of more than this gets a mark. */
const MARGIN = 0.1;

const { values: options, positionals } = parseArgs({
  args: Bun.argv.slice(2),
  options: { group: { type: "string", default: "all" } },
  allowPositionals: true,
});
const serving = positionals[0] === "serve";
const [beforeFolder, afterFolder, roundsText = "3"] = serving ? positionals.slice(1) : positionals;
const rounds = Number(roundsText);
if (!beforeFolder || !afterFolder || !(rounds >= 1) || !["main", "held-out", "all"].includes(options.group)) {
  console.error(
    "usage: bun bench/compare.ts BEFORE_FOLDER AFTER_FOLDER [ROUNDS] [--group main|held-out|all]",
  );
  process.exit(1);
}

type Index = typeof import("../src/index.ts");
type Fetch = (request: Request) => Response | Promise<Response>;

const load = <T>(folder: string, file: string): Promise<T> => import(resolve(folder, "src", file));
const before = await load<Index>(beforeFolder, "index.ts");
const after = await load<Index>(afterFolder, "index.ts");
const { http } = await load<typeof import("../src/client.ts")>(beforeFolder, "client.ts");

// The package is named by a variable, so that this type-checks without it.
const SHM_PACKAGE: string = "shm-transport";
let shmTransport: { serve(service: object): Promise<unknown> } | undefined;
let shmMissing = "";
try {
  shmTransport = await import(SHM_PACKAGE);
} catch (error) {
  shmMissing = String(error);
}

// The apps.

const Order = z.object({ sku: z.string(), quantity: z.number().int(), notes: z.array(z.string()) });
const Cart = z.object({
  customer: z.object({
    name: z.string(),
    email: z.string(),
    address: z.object({ street: z.string(), city: z.string(), zip: z.string(), country: z.string() }),
  }),
  items: z.array(
    z.object({
      sku: z.string(),
      quantity: z.number().int(),
      price: z.number(),
      options: z.object({ size: z.string(), gift: z.boolean(), tags: z.array(z.string()) }),
    }),
  ),
  note: z.string(),
});
const userOf = (id: string) => ({ id, name: "Ada Lovelace", email: "ada@example.com", admin: true });
const VERSION = "moradon benchmark 1.0";

/** The two routes of bench/apps.ts. */
function moradonMain({ App }: Index): Fetch {
  const app = new App()
    .get("/users/:id", (c) => c.json(userOf(c.req.param("id"))))
    .post("/orders", { json: Order }, (c) => c.json(c.req.valid("json"), 201));
  return app.fetch as Fetch;
}

function moradonHeldOut({ App }: Index): Fetch {
  const traced = new App()
    .use((c, next) => {
      c.header("x-trace", "1");
      return next();
    })
    .get("/", (c) => c.json({ traced: true }));
  const app = new App()
    .get("/health", (c) => c.json({ ok: true }))
    .get("/teams/:team/members/:member", (c) =>
      c.json({ team: c.req.param("team"), member: c.req.param("member") }),
    )
    .get("/search", (c) => c.json({ q: c.req.query("q") }))
    .post("/carts", { json: Cart }, (c) => c.json(c.req.valid("json"), 201))
    .get("/version", (c) => c.text(VERSION))
    .get("/async/:id", async (c) => {
      await null;
      return c.json(userOf(c.req.param("id")));
    })
    .route("/traced", traced)
    .post("/orders", { json: Order }, (c) => c.json(c.req.valid("json"), 201));
  return app.fetch as Fetch;
}

const honoCheck = <S extends z.ZodType>(schema: S) =>
  validator("json", (value, c) => {
    const result = schema.safeParse(value);
    return result.success ? (result.data as z.output<S>) : c.json({ error: "invalid" }, 400);
  });

function honoMain(): Fetch {
  const app = new Hono()
    .get("/users/:id", (c) => c.json(userOf(c.req.param("id"))))
    .post("/orders", honoCheck(Order), (c) => c.json(c.req.valid("json"), 201));
  return (request) => app.fetch(request);
}

function honoHeldOut(): Fetch {
  const app = new Hono()
    .get("/health", (c) => c.json({ ok: true }))
    .get("/teams/:team/members/:member", (c) =>
      c.json({ team: c.req.param("team"), member: c.req.param("member") }),
    )
    .get("/search", (c) => c.json({ q: c.req.query("q") }))
    .post("/carts", honoCheck(Cart), (c) => c.json(c.req.valid("json"), 201))
    .get("/version", (c) => c.text(VERSION, 200, { "content-type": "text/plain; charset=utf-8" }))
    .get("/async/:id", async (c) => {
      await null;
      return c.json(userOf(c.req.param("id")));
    })
    .get(
      "/traced",
      async (c, next) => {
        c.header("x-trace", "1");
        await next();
      },
      (c) => c.json({ traced: true }),
    )
    .post("/orders", honoCheck(Order), (c) => c.json(c.req.valid("json"), 201));
  return (request) => app.fetch(request);
}

function elysiaMain(): Fetch {
  const app = new Elysia()
    .get("/users/:id", ({ params }) => userOf(params.id))
    .post("/orders", ({ body, status }) => status(201, body), { body: Order });
  return (request) => app.fetch(request);
}

function elysiaHeldOut(): Fetch {
  const app = new Elysia()
    .get("/health", () => ({ ok: true }))
    .get("/teams/:team/members/:member", ({ params }) => ({ team: params.team, member: params.member }))
    .get("/search", ({ query }) => ({ q: query.q }))
    .post("/carts", ({ body, status }) => status(201, body), { body: Cart })
    // Without this, as in Hono above, a direct call has no content type, and the client leaves the body unread.
    .get("/version", ({ set }) => {
      set.headers["content-type"] = "text/plain; charset=utf-8";
      return VERSION;
    })
    .get("/async/:id", async ({ params }) => {
      await null;
      return userOf(params.id);
    })
    .get("/traced", () => ({ traced: true }), {
      beforeHandle: ({ set }) => {
        set.headers["x-trace"] = "1";
      },
    })
    // Elysia answers 422 to an invalid input by itself.
    .post("/orders", ({ body, status }) => status(201, body), {
      body: Order,
      error: ({ code, status }) => (code === "VALIDATION" ? status(400, { error: "invalid" }) : undefined),
    });
  return (request) => app.fetch(request);
}

/** No framework: only what the answers need, with the headers of src/middleware/secure-headers.ts. */
const secure = (type: string) => ({
  "content-type": type,
  "x-content-type-options": "nosniff",
  "x-frame-options": "SAMEORIGIN",
  "referrer-policy": "strict-origin-when-cross-origin",
  "cross-origin-opener-policy": "same-origin",
});
const JSON_HEADERS = secure("application/json");
const TEXT_HEADERS = secure("text/plain; charset=utf-8");
const TRACED_HEADERS = { ...JSON_HEADERS, "x-trace": "1" };
const answer = (value: unknown, status = 200, headers: Record<string, string> = JSON_HEADERS) =>
  new Response(JSON.stringify(value), { status, headers });
const notFound = () => answer({ error: "not found" }, 404);
const checked = async (request: Request, schema: z.ZodType) => {
  const result = schema.safeParse(await request.json());
  return result.success ? answer(result.data, 201) : answer({ error: "invalid" }, 400);
};
const pathOf = (url: string) => {
  const start = url.indexOf("/", url.indexOf("://") + 3);
  const mark = url.indexOf("?", start);
  return url.slice(start, mark < 0 ? url.length : mark);
};

const floorMain: Fetch = (request) => {
  const path = pathOf(request.url);
  if (request.method === "GET" && path.startsWith("/users/")) return answer(userOf(path.slice(7)));
  if (request.method === "POST" && path === "/orders") return checked(request, Order);
  return notFound();
};

const floorHeldOut: Fetch = (request) => {
  const { url, method } = request;
  const path = pathOf(url);
  if (method === "POST") {
    if (path === "/carts") return checked(request, Cart);
    if (path === "/orders") return checked(request, Order);
    return notFound();
  }
  if (path === "/health") return answer({ ok: true });
  if (path === "/search") return answer({ q: new URLSearchParams(url.slice(url.indexOf("?"))).get("q") });
  if (path === "/version") return new Response(VERSION, { headers: TEXT_HEADERS });
  if (path === "/traced") return answer({ traced: true }, 200, TRACED_HEADERS);
  if (path.startsWith("/async/")) {
    return (async () => {
      await null;
      return answer(userOf(path.slice(7)));
    })();
  }
  const parts = path.split("/");
  if (parts.length === 5 && parts[1] === "teams" && parts[3] === "members") {
    return answer({ team: decodeURIComponent(parts[2]!), member: decodeURIComponent(parts[4]!) });
  }
  return notFound();
};

// The requests.

interface Case {
  readonly request: ServiceRequest;
  readonly status: number;
}

const get = (target: string, status = 200): Case => ({
  request: { method: "GET", target, headers: [], body: null, timeoutMs: 30_000 },
  status,
});
const post = (target: string, value: unknown, status = 201): Case => ({
  request: {
    method: "POST",
    target,
    headers: [["content-type", "application/json"]],
    body: JSON.stringify(value),
    timeoutMs: 30_000,
  },
  status,
});

const cart = {
  customer: {
    name: "Paul Atreides",
    email: "paul@example.com",
    address: { street: "1 Sietch Tabr", city: "Arrakeen", zip: "10191", country: "Arrakis" },
  },
  items: Array.from({ length: 14 }, (_, i) => ({
    sku: `spice-melange-${i}`,
    quantity: i + 1,
    price: 12.5 + i,
    options: { size: "medium", gift: i % 2 === 0, tags: ["desert", "rare"] },
  })),
  note: "Leave it by the door.",
};

const APPS = ["before", "after", "hono", "elysia", "floor"] as const;
type AppName = (typeof APPS)[number];

interface Group {
  readonly fetches: () => Record<AppName, Fetch>;
  readonly requests: Record<string, Case>;
  readonly shm: boolean;
}

const GROUPS: Record<string, Group> = {
  main: {
    fetches: () => ({
      before: moradonMain(before),
      after: moradonMain(after),
      hono: honoMain(),
      elysia: elysiaMain(),
      floor: floorMain,
    }),
    requests: {
      "GET with a parameter": get("/users/42"),
      "POST with checked JSON": post("/orders", {
        sku: "tea-earl-grey",
        quantity: 3,
        notes: ["hot", "no milk"],
      }),
    },
    shm: true,
  },
  "held-out": {
    fetches: () => ({
      before: moradonHeldOut(before),
      after: moradonHeldOut(after),
      hono: honoHeldOut(),
      elysia: elysiaHeldOut(),
      floor: floorHeldOut,
    }),
    requests: {
      "fixed path": get("/health"),
      "two parameters, one encoded": get("/teams/atreides/members/Paul%20Atreides"),
      "query value": get("/search?q=spice"),
      "2 KB checked JSON": post("/carts", cart),
      "text reply": get("/version"),
      "async handler": get("/async/42"),
      "middleware sets a header": get("/traced"),
      "unknown path (404)": get("/no/such/path", 404),
      "invalid body (400)": post("/orders", { sku: 1 }, 400),
    },
    shm: false,
  },
};

const chosen = Object.entries(GROUPS).filter(([name]) => options.group === "all" || options.group === name);
const fetches = new Map(chosen.map(([name, group]) => [name, group.fetches()]));

// The server.

const socketOf = (folder: string, group: string, app: string) => `${folder}/${group}-${app}.sock`;

/** Moradon carries its own app over shared memory. Others take a `Request` made of what arrives. */
async function serveShm(group: string, apps: Record<AppName, Fetch>): Promise<void> {
  const { readRequest, writeResponse } = await load<typeof import("../src/shm/envelope.ts")>(
    beforeFolder!,
    "shm/envelope.ts",
  );
  const fetchService = (fetch: Fetch) => ({
    borrowRequests: true,
    handler: async (bytes: Parameters<typeof readRequest>[0]) => {
      const { method, target, headers, body } = readRequest(bytes);
      const response = await fetch(
        new Request(`http://localhost${target}`, { method, headers, body: body as string | null }),
      );
      const text = await response.text();
      return writeResponse({ status: response.status, headers: response.headers, body: text }).slice();
    },
  });
  for (const name of APPS) {
    let service: object = fetchService(apps[name]);
    if (name === "before" || name === "after") {
      const folder = name === "before" ? beforeFolder! : afterFolder!;
      const { App } = name === "before" ? before : after;
      const { shmService } = await load<typeof import("../src/shm/index.ts")>(folder, "shm/index.ts");
      const app = new App()
        .get("/users/:id", (c) => c.json(userOf(c.req.param("id"))))
        .post("/orders", { json: Order }, (c) => c.json(c.req.valid("json"), 201));
      service = shmService(app);
    }
    await shmTransport!.serve({ path: socketOf(process.env.BENCH_FOLDER!, group, name), ...service });
  }
}

async function serveAll(): Promise<void> {
  const ports: Record<string, number> = {};
  for (const [group, apps] of fetches) {
    for (const name of APPS) ports[`${group} ${name}`] = Bun.serve({ port: 0, fetch: apps[name] }).port!;
    if (shmTransport && GROUPS[group]!.shm) await serveShm(group, apps);
  }
  console.log(JSON.stringify(ports));
}

// The measuring.

interface Result {
  /** Microseconds. */
  readonly p50: number;
  readonly perSecond: number;
}

async function call(connection: Connection, { request, status }: Case): Promise<void> {
  const response = await connection.send(request);
  if (response.status !== status)
    throw new Error(`${request.target}: status ${response.status}: ${response.body}`);
  if (status < 300 && (response.body as string).startsWith("{")) JSON.parse(response.body as string);
}

const callFor = async (
  connection: Connection,
  what: Case,
  milliseconds: number,
  note: (nanoseconds: number) => void = () => {},
) => {
  const end = performance.now() + milliseconds;
  while (performance.now() < end) {
    const start = Bun.nanoseconds();
    await call(connection, what);
    note(Bun.nanoseconds() - start);
  }
};

interface Samples {
  readonly latencies: number[];
  count: number;
  milliseconds: number;
}

async function measureSlice(connection: Connection, what: Case, samples: Samples): Promise<void> {
  // Otherwise one app pays for the garbage of another.
  Bun.gc(true);
  await callFor(connection, what, SETTLE_MS);
  await callFor(connection, what, SLICE_MS, (nanoseconds) => samples.latencies.push(nanoseconds));
  const start = performance.now();
  await Promise.all(
    Array.from({ length: CONCURRENCY }, () => callFor(connection, what, SLICE_MS, () => samples.count++)),
  );
  samples.milliseconds += performance.now() - start;
}

/** One round of the apps for one request and way. */
async function measureTogether(cases: Measured[], round: number): Promise<void> {
  const samples = new Map<Measured, Samples>();
  for (const one of cases) {
    samples.set(one, { latencies: [], count: 0, milliseconds: 0 });
    await callFor(one.connection, one.what, WARM_UP_MS);
  }
  for (let slice = 0; slice < SLICES; slice++) {
    // Each turn starts with another one, since the first has it harder.
    const first = (round + slice) % cases.length;
    for (const one of [...cases.slice(first), ...cases.slice(0, first)]) {
      await measureSlice(one.connection, one.what, samples.get(one)!);
    }
  }
  for (const [{ row, name }, { latencies, count, milliseconds }] of samples) {
    row.runs[name].push({ p50: median(latencies) / 1000, perSecond: (count / milliseconds) * 1000 });
  }
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/** Whether the apps of a group answer alike, since a fast wrong answer would be worth nothing. */
async function checkAnswers(group: string, apps: Record<AppName, Fetch>): Promise<void> {
  for (const [requestName, { request, status }] of Object.entries(GROUPS[group]!.requests)) {
    let expected: string | undefined;
    for (const name of APPS) {
      const { method, target, headers, body } = request;
      const response = await apps[name](new Request(`http://localhost${target}`, { method, headers, body }));
      const text = await response.text();
      const fail = (why: string) => {
        throw new Error(`${group}, ${requestName}, ${name}: ${why}: ${response.status} ${text}`);
      };
      if (response.status !== status) fail("wrong status");
      if (target === "/traced" && response.headers.get("x-trace") !== "1") fail("no x-trace header");
      // Each framework words its errors its own way.
      if (status >= 300) continue;
      // The client leaves a body without a type unread.
      if (!response.headers.has("content-type")) fail("no content type");
      expected ??= text;
      if (text !== expected) fail("another body than before's");
    }
  }
}

interface Row {
  readonly request: string;
  readonly way: string;
  readonly runs: Record<AppName, Result[]>;
}

interface Measured {
  readonly row: Row;
  readonly name: AppName;
  readonly connection: Connection;
  readonly what: Case;
}

const formatTime = (value: number) => value.toFixed(value < 10 ? 2 : 1);
const formatRate = (value: number) => `${(value / 1000).toFixed(value < 100_000 ? 1 : 0)}k`;
const percent = (value: number) => `${Math.round(value * 100)}%`;

function formatCell(runs: Result[]): string {
  const range = (values: number[], format: (value: number) => string) =>
    `${format(median(values))} (${format(Math.min(...values))}–${format(Math.max(...values))})`;
  const times = runs.map((run) => run.p50);
  const rates = runs.map((run) => run.perSecond);
  return `${range(times, formatTime)} µs<br>${range(rates, formatRate)}/s`;
}

/** How much faster `a` is than `b`, by the time and by the rate. */
function lead(a: Result[], b: Result[]): { time: number; rate: number } {
  const of = (runs: Result[], key: keyof Result) => median(runs.map((run) => run[key]));
  return { time: of(b, "p50") / of(a, "p50") - 1, rate: of(a, "perSecond") / of(b, "perSecond") - 1 };
}

function marksOf({ runs }: Row): string {
  const marks: string[] = [];
  const mark = (text: string, { time, rate }: { time: number; rate: number }) => {
    const by = [
      ...(time > MARGIN ? [`time ${percent(time)}`] : []),
      ...(rate > MARGIN ? [`rate ${percent(rate)}`] : []),
    ];
    if (by.length > 0) marks.push(`**${text}** (${by.join(", ")})`);
  };
  mark("Hono beats after", lead(runs.hono, runs.after));
  mark("Elysia beats after", lead(runs.elysia, runs.after));
  // Slower by 10% is a time of more than 1.1 times, or a rate of less than 0.9 times.
  const { time, rate } = lead(runs.after, runs.before);
  const slower = [
    ...(1 / (1 + time) - 1 > MARGIN ? [`time +${percent(1 / (1 + time) - 1)}`] : []),
    ...(-rate > MARGIN ? [`rate −${percent(-rate)}`] : []),
  ];
  if (slower.length > 0) marks.push(`**after slower than before** (${slower.join(", ")})`);
  return marks.join("; ");
}

function printTable(group: string, rows: Row[]): void {
  console.log(`\n### ${group}: ${rounds} rounds\n`);
  console.log(`| Request, way | ${APPS.join(" | ")} | marks |`);
  console.log(`|---|${APPS.map(() => "---|").join("")}---|`);
  for (const row of rows) {
    const cells = APPS.map((name) => formatCell(row.runs[name]));
    console.log(`| ${row.request}, ${row.way} | ${cells.join(" | ")} | ${marksOf(row)} |`);
  }
  const gaps = rows.map(({ runs }) => lead(runs.after, runs.before));
  console.log(
    `\nLargest difference of after from before: median time ${percent(Math.max(...gaps.map((gap) => Math.abs(gap.time))))}, rate ${percent(Math.max(...gaps.map((gap) => Math.abs(gap.rate))))}.`,
  );
}

async function measureAll(): Promise<void> {
  for (const [group, apps] of fetches) await checkAnswers(group, apps);
  if (!shmTransport) console.log(`Shared memory SKIPPED: ${SHM_PACKAGE} can't be imported (${shmMissing}).`);
  const folder = (await Bun.$`mktemp -d`.text()).trim();
  const server = Bun.spawn(
    [
      process.execPath,
      "--no-install",
      import.meta.path,
      "serve",
      beforeFolder!,
      afterFolder!,
      "--group",
      options.group,
    ],
    { env: { ...process.env, BENCH_FOLDER: folder }, stdout: "pipe", stderr: "inherit" },
  );
  try {
    const { value } = await server.stdout.getReader().read();
    const ports: Record<string, number> = JSON.parse(new TextDecoder().decode(value));
    const shm = shmTransport
      ? (await load<typeof import("../src/shm/index.ts")>(beforeFolder!, "shm/index.ts")).shm
      : undefined;

    for (const [group, apps] of fetches) {
      const { requests, shm: hasShm } = GROUPS[group]!;
      const ways: Record<string, (name: AppName) => Connection> = {
        "direct call": (name) => http("http://localhost", apps[name]),
        HTTP: (name) => http(`http://localhost:${ports[`${group} ${name}`]}`),
      };
      if (shm && hasShm) ways["shared memory"] = (name) => shm(socketOf(folder, group, name));
      const rows: Row[] = [];
      const cases: Measured[] = [];
      for (const [request, what] of Object.entries(requests)) {
        for (const [way, connect] of Object.entries(ways)) {
          const row: Row = { request, way, runs: { before: [], after: [], hono: [], elysia: [], floor: [] } };
          rows.push(row);
          for (const name of APPS) cases.push({ row, name, connection: connect(name), what });
        }
      }
      for (const { connection, what } of cases) await callFor(connection, what, PRIME_MS);
      for (let round = 0; round < rounds; round++) {
        console.error(`${group}: round ${round + 1} of ${rounds}`);
        // The apps of one row are next to each other in `cases`.
        for (let start = 0; start < cases.length; start += APPS.length) {
          await measureTogether(cases.slice(start, start + APPS.length), round);
        }
      }
      printTable(group, rows);
    }
  } finally {
    server.kill();
    await Bun.$`rm -r ${folder}`;
  }
  process.exit();
}

if (serving) await serveAll();
else await measureAll();
