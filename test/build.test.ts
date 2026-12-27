/** Builds a project with `moradon build`, and runs what comes out without the project's folder. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { cp, mkdir, readdir, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MORADON = new URL("../src/cli/main.ts", import.meta.url).pathname;
const canCompile = Bun.semver.order(Bun.version, "1.5.0") >= 0;
const folder = mkdtempSync(join(tmpdir(), "moradon-test-"));
const project = join(folder, "shop");
const running = new Set<Bun.Subprocess>();
afterAll(() => {
  for (const program of running) program.kill("SIGKILL");
  rmSync(folder, { recursive: true });
});

async function run(command: string[], cwd = project) {
  const program = Bun.spawn([process.execPath, ...command], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, errors] = await Promise.all([
    new Response(program.stdout).text(),
    new Response(program.stderr).text(),
  ]);
  return { code: await program.exited, output: out + errors };
}

async function until<T>(attempt: () => Promise<T | undefined>, maxMs = 8000): Promise<T> {
  const end = performance.now() + maxMs;
  while (performance.now() < end) {
    const result = await attempt().catch(() => undefined);
    if (result !== undefined) return result;
    await Bun.sleep(20);
  }
  throw new Error("that took too long");
}

/** Runs a program that serves the app, and gives how to reach it. */
async function start(command: string[], cwd: string) {
  const env = { ...process.env, PORT: "0", LOG_FORMAT: "json", LOG_LEVEL: "info", NODE_ENV: "production" };
  const program = Bun.spawn(command, { cwd, env, stdout: "pipe", stderr: "pipe" });
  running.add(program);
  let output = "";
  for (const stream of [program.stdout, program.stderr]) {
    void (async () => {
      for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>)
        output += new TextDecoder().decode(chunk);
    })();
  }
  const url = await until(async () => /serving (http[^"]+)/.exec(output)?.[1]);
  return {
    program,
    output: () => output,
    /** Uses a connection of its own, so that any process may answer. */
    get: (path: string) => fetch(new URL(path, url), { keepalive: false }),
    url,
  };
}

type Running = Awaited<ReturnType<typeof start>>;

const pidsOf = async ({ get }: Running) =>
  new Set(await Promise.all(Array.from({ length: 40 }, async () => (await get("/pid")).text())));

const change = async (file: string, from: string, to: string) => {
  const path = join(project, file);
  const text = await Bun.file(path).text();
  if (!text.includes(from)) throw new Error(`${file} has no ${from}`);
  await Bun.write(path, text.replace(from, to));
};

beforeAll(async () => {
  const { code, output } = await run([MORADON, "new", "shop", "--page", "react"], folder);
  if (code !== 0) throw new Error(output);
  await change("src/create-app.ts", "import { App,", "import { App, files, Threads,");
  await change(
    "src/create-app.ts",
    '    .get("/health"',
    `    .get("/pid", (c) => c.text(String(process.pid)))
    .get("/double", async (c) => c.json(await work.run("double", [21])))
    .get("/version", (c) => c.text("one"))
    .post("/crash", () => process.exit(3))
    .get("/public/*", files("./public"))
    .get("/health"`,
  );
  const path = join(project, "src/create-app.ts");
  const threads = `const work = new Threads<typeof import("./work.ts")>(new URL("./work.ts", import.meta.url));`;
  await Bun.write(path, `${await Bun.file(path).text()}\n${threads}\n`);
  await Bun.write(join(project, "src/work.ts"), "export const double = (n: number) => n * 2;\n");
  await Bun.write(join(project, "public/hello.txt"), "hello");
}, 60_000);

/** The page with its script, and its headers. */
async function expectPage({ get, url }: Running) {
  const reply = await get("/");
  expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
  const script = /src="(\/_moradon\/[^"]+\.js)"/.exec(await reply.text())![1]!;
  const statuses = await Promise.all(Array.from({ length: 20 }, async () => (await get(script)).status));
  expect(new Set(statuses)).toEqual(new Set([200]));
  const [small, whole] = await Promise.all(
    ["br", "identity"].map((encoding) =>
      fetch(new URL(script, url), { headers: { "accept-encoding": encoding } }),
    ),
  );
  expect(small!.headers.get("content-encoding")).toBe("br");
  expect(whole!.headers.get("content-encoding")).toBeNull();
  for (const { headers } of [small!, whole!]) {
    expect(headers.get("content-type")).toContain("javascript");
    expect(headers.get("vary")).toBe("accept-encoding");
  }
  expect(await small!.text()).toBe(await whole!.text());
  return script;
}

test("pages that are built are used until something changes", async () => {
  expect(await run([MORADON, "build", "--pages"])).toMatchObject({
    code: 0,
    output: "built the pages in dist/pages\n",
  });
  expect((await readdir(join(project, "dist"))).sort()).toEqual([".gitignore", "pages"]);
  const serve = () => start([process.execPath, "src/main.ts"], project);
  // Something that no build would make shows where the page comes from.
  await change("dist/pages/pages.json", "<title>shop", "<title>built before");
  const before = await serve();
  expect(await (await before.get("/")).text()).toContain("<title>built before");
  await expectPage(before);
  before.program.kill("SIGTERM");
  expect(await before.program.exited).toBe(0);

  await change("src/page/style.css", "36rem", "37rem");
  const after = await serve();
  expect(await (await after.get("/")).text()).toContain("<title>shop");
  await expectPage(after);
  expect(after.output()).toContain("of another version, so they are built again");
  after.program.kill("SIGTERM");
  expect(await after.program.exited).toBe(0);
}, 30_000);

test("says what is wrong", async () => {
  expect((await run([MORADON, "build", "src/other.ts"])).output).toContain("there is no src/other.ts in");
  if (!canCompile) expect((await run([MORADON, "build"])).output).toContain("needs Bun 1.5.0 or later");
});

test.skipIf(!canCompile)(
  "one executable is the whole app",
  async () => {
    const build = () => run([MORADON, "build", "--asset", "public"]);
    const { code, output } = await build();
    expect(output).toStartWith("made dist/shop (");
    expect(code).toBe(0);
    const first = join(folder, "first");
    await rename(join(project, "dist/shop"), first);
    await change("src/create-app.ts", '"one"', '"two"');
    await build();
    await change("src/create-app.ts", '"two"', '"one"');

    // It has to do without the files that it was made from.
    const server = join(folder, "server");
    await mkdir(server);
    await cp(first, join(server, "shop"));
    const away = join(folder, "away");
    await rename(project, away);
    try {
      const app = await start([join(server, "shop")], server);
      await expectPage(app);
      expect(await (await app.get("/public/hello.txt")).text()).toBe("hello");
      expect((await app.get("/public/none.txt")).status).toBe(404);
      expect(await (await app.get("/double")).json()).toBe(42);
      expect((await app.get("/api/docs/docs.js")).status).toBe(200);
      expect(await (await app.get("/api/docs")).text()).toContain("docs.js");
      const note = { method: "POST", body: '{"text":"hi"}', headers: { "content-type": "application/json" } };
      expect((await fetch(new URL("/api/notes", app.url), note)).status).toBe(201);
      expect((await fetch(new URL("/api/notes", app.url), { ...note, body: '{"text":""}' })).status).toBe(
        400,
      );
      expect(await (await app.get("/api/notes")).json()).toMatchObject([{ text: "hi" }]);

      // A process that crashes is replaced.
      const pids = await pidsOf(app);
      expect(pids.size).toBeGreaterThan(1);
      await fetch(new URL("/crash", app.url), { method: "POST" }).catch(() => {});
      await until(async () =>
        app.output().includes("ended with 3, so another one replaces it") ? true : undefined,
      );
      await until(async () => ([...(await pidsOf(app))].some((pid) => !pids.has(pid)) ? true : undefined));

      // A new executable takes over without a pause.
      await cp(join(away, "dist/shop"), join(server, "new"));
      await rename(join(server, "new"), join(server, "shop"));
      expect(await (await app.get("/version")).text()).toBe("one");
      app.program.kill("SIGHUP");
      const failed: unknown[] = [];
      await until(async () => {
        const answers = await Promise.all(
          Array.from({ length: 20 }, async () => (await app.get("/version")).text()),
        ).catch((error) => failed.push(error));
        return Array.isArray(answers) && answers.every((answer) => answer === "two") ? true : undefined;
      });
      expect(failed).toEqual([]);
      await expectPage(app);

      app.program.kill("SIGTERM");
      expect(await app.program.exited).toBe(0);
    } finally {
      await rename(away, project);
    }
  },
  60_000,
);
