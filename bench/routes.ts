/**
 * Measures what the parts of a request cost in one process: `bun bench/routes.ts [ROUNDS]`. The server is a process
 * of its own. Rounds go through all the cases in turn, so that whatever else the machine does hits them alike.
 * With `TEST_POSTGRES_URL`, sessions are measured in that database too.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App, Database, SqlSessions, type SqlSessionsOptions, serve, session } from "../src/index.ts";

const WARM_UP_MS = 300;
const MEASURE_MS = 700;
const CONCURRENCY = 64;

const { TEST_POSTGRES_URL, BENCH_FOLDER } = process.env;

const withSession = (database: Database, options?: SqlSessionsOptions) =>
  new App()
    .use(session<{ user: number }>({ store: new SqlSessions(database, options), secure: false }))
    .post("/start", (c) => {
      c.get("session").start({ user: 1 });
      return c.body(null, 204);
    })
    .get("/", (c) => c.json(c.get("session").data ?? null));

async function serveAll(): Promise<void> {
  const database = new Database(`sqlite://${BENCH_FOLDER}/bench.db`);
  const { sql } = database;
  await sql`CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)`;
  await sql`INSERT INTO notes (text) VALUES ('buy milk')`;
  const app = new App()
    .with(database)
    .get("/plain", (c) => c.json({ id: 1, text: "buy milk" }))
    .get("/row", async (c) => c.json((await sql`SELECT * FROM notes WHERE id = ${1}`)[0]))
    .get("/writes", async (c) => {
      await database.transaction(async () => {
        for (let i = 0; i < 20; i++) await sql`INSERT INTO notes (text) VALUES (${"buy milk"})`;
      });
      return c.json(null);
    })
    .route("/sqlite", withSession(database))
    .route("/sqlite-cached", withSession(database, { cacheSeconds: 5 }));
  if (TEST_POSTGRES_URL) {
    const postgres = new Database(TEST_POSTGRES_URL);
    app
      .with(postgres)
      .route("/postgres", withSession(postgres))
      .route("/postgres-cached", withSession(postgres, { cacheSeconds: 5 }));
  }
  const quiet = await serve(app, { port: 0, logRequests: false, signals: false });
  const logging = await serve(app, { port: 0, signals: false });
  console.error(JSON.stringify([quiet.url.origin, logging.url.origin]));
}

async function perSecond(url: string, cookie: string): Promise<number> {
  const sendFor = async (milliseconds: number) => {
    let count = 0;
    const start = performance.now();
    const client = async () => {
      while (performance.now() - start < milliseconds) {
        const reply = await fetch(url, { headers: { cookie } });
        if (!reply.ok) throw new Error(`status ${reply.status}`);
        await reply.arrayBuffer();
        count++;
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, client));
    return (count / (performance.now() - start)) * 1000;
  };
  await sendFor(WARM_UP_MS);
  return sendFor(MEASURE_MS);
}

const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

async function measureAll(rounds: number): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "moradon-bench-"));
  const server = Bun.spawn([process.execPath, import.meta.path, "serve"], {
    env: { ...process.env, BENCH_FOLDER: folder, NODE_ENV: "production", LOG_LEVEL: "info" },
    stdout: "ignore",
    stderr: "pipe",
  });
  try {
    const { value } = await server.stderr.getReader().read();
    const [quiet, logging] = JSON.parse(new TextDecoder().decode(value));
    const cases: Record<string, string> = {
      "A small reply": `${quiet}/plain`,
      "The same, logged": `${logging}/plain`,
      "Reads a row from SQLite": `${quiet}/row`,
      "Writes 20 rows to SQLite in a transaction": `${quiet}/writes`,
    };
    for (const name of TEST_POSTGRES_URL ? ["sqlite", "postgres"] : ["sqlite"]) {
      cases[`Session in ${name}`] = `${quiet}/${name}`;
      cases[`Session in ${name}, cached`] = `${quiet}/${name}-cached`;
    }
    const results = new Map<string, number[]>();
    for (let round = 0; round < rounds; round++) {
      for (const [name, url] of Object.entries(cases)) {
        const start = name.startsWith("Session")
          ? await fetch(`${url}/start`, { method: "POST" })
          : undefined;
        const cookie = start?.headers.get("set-cookie")?.split(";")[0] ?? "";
        results.set(name, [...(results.get(name) ?? []), await perSecond(url, cookie)]);
      }
    }
    console.table(
      Object.fromEntries(
        [...results].map(([name, all]) => [name, { "requests/s": Math.round(median(all)) }]),
      ),
    );
  } finally {
    server.kill();
    await rm(folder, { recursive: true });
  }
}

if (process.argv[2] === "serve") await serveAll();
else await measureAll(Number(process.argv[2] ?? 3));
