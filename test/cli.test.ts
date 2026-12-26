/** Makes a project as a newcomer would, which needs npm, and works on it with `moradon dev`. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MORADON = new URL("../src/cli/main.ts", import.meta.url).pathname;
const folder = mkdtempSync(join(tmpdir(), "moradon-test-"));
const project = join(folder, "shop");
afterAll(() => rmSync(folder, { recursive: true }));

async function run(command: string[], cwd = project, settings: Record<string, string> = {}) {
  const program = Bun.spawn([process.execPath, ...command], {
    cwd,
    env: { ...process.env, ...settings },
    stdout: "pipe",
    stderr: "pipe",
  });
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

async function make(name: string, ...options: string[]) {
  const { code, output } = await run([MORADON, "new", name, ...options], folder);
  if (code !== 0) throw new Error(output);
  return { path: join(folder, name), output };
}

const read = (path: string, file: string) => Bun.file(join(path, file)).text();

async function passes(path: string) {
  const [types, tests] = await Promise.all([run(["run", "check"], path), run(["test"], path)]);
  expect(types).toMatchObject({ code: 0 });
  expect(tests).toMatchObject({ code: 0, output: expect.stringContaining("0 fail") });
}

const hasPage = async (path: string) =>
  (await readdir(join(path, "src"))).includes("page") ||
  (await read(path, "package.json")).includes("react") ||
  (await read(path, "src/create-app.ts")).includes(".page(") ||
  (await read(path, "tsconfig.json")).includes("jsx") ||
  (await read(path, "README.md")).includes("src/page");

beforeAll(() => make("shop"), 60_000);

test("a new project has right types, and passes its tests", async () => {
  await passes(project);
  expect(JSON.parse(await read(project, "package.json"))).toHaveProperty("name", "shop");
  expect(await read(project, ".gitignore")).toContain(".env");
  expect(await hasPage(project)).toBe(false);
}, 30_000);

test("so does one with accounts", async () => {
  const { path, output } = await make("club", "--accounts");
  expect(output).toContain("open http://localhost:3000/api/docs\n");
  await passes(path);
  expect(await hasPage(path)).toBe(false);
}, 60_000);

test.each([
  ["a page", [], "/"],
  ["a page and accounts", ["--accounts"], "/*"],
])(
  "and one with %s",
  async (_, options, pagePath) => {
    const { path, output } = await make(`react${options.length}`, "--page", "react", ...options);
    expect(output).toContain("open http://localhost:3000\n");
    await passes(path);
    expect(await read(path, "src/create-app.ts")).toContain(`    .page("${pagePath}", page)\n`);
    // With accounts, the list of routes is for those who have one.
    expect(await read(path, "src/create-app.ts")).toMatch(/\.docs\(.+\);\n}/);
    expect(await read(path, "README.md")).toContain("The page, in React");
    expect(await read(path, "README.md")).not.toContain("which your page or app has to answer");
    // Whatever else the page needs comes on top of what the server has.
    expect(JSON.parse(await read(path, "package.json"))).toMatchObject({
      dependencies: { react: expect.any(String), zod: expect.any(String) },
      devDependencies: { "@types/react": expect.any(String), "@types/bun": expect.any(String) },
    });
    expect(JSON.parse(await read(path, "tsconfig.json")).compilerOptions).toMatchObject({
      jsx: "react-jsx",
      strict: true,
    });
  },
  60_000,
);

test("says what is wrong with a command", async () => {
  expect(await run([MORADON, "new", "shop"], folder)).toEqual({
    code: 1,
    output: `${project} isn't empty\n`,
  });
  expect((await run([MORADON, "new", "My App"], folder)).output).toContain("can't be the name of a package");
  expect((await run([MORADON, "new", "site", "--page", "vue"], folder)).output).toBe(
    'there is no page "vue". These are there: react\n',
  );
  for (const wrong of [["--page"], ["--pages", "react"], ["again"]]) {
    const { code, output } = await run([MORADON, "new", "site", ...wrong], folder);
    expect({ code, output }).toEqual({ code: 1, output: expect.stringContaining("Usage:") });
  }
  expect(await readdir(folder)).not.toContain("site");
  expect((await run([MORADON, "nwe"], folder)).output).toStartWith('there is no command "nwe"\n\nUsage:');
  expect((await run([MORADON, "dev"], folder)).output).toContain("there is no src/main.ts in");
});

test("dev runs the app again when code, settings or migrations change", async () => {
  const program = Bun.spawn([process.execPath, "run", "dev"], {
    cwd: project,
    env: { ...process.env, PORT: "0", LOG_LEVEL: "info" },
    stdout: "pipe",
    stderr: "ignore",
  });
  let output = "";
  const reading = (async () => {
    for await (const chunk of program.stdout as unknown as AsyncIterable<Uint8Array>)
      output += new TextDecoder().decode(chunk);
  })();
  const health = async () => {
    const url = Bun.stripANSI(output)
      .match(/serving (\S+)/g)
      ?.at(-1)
      ?.slice(8);
    return url ? (await fetch(new URL("/health", url))).text() : undefined;
  };
  const says = (text: string) => until(async () => ((await health()) === text ? true : undefined));
  const change = async (file: string, from: string, to: string) => {
    const path = join(project, file);
    await Bun.write(path, (await Bun.file(path).text()).replace(from, to));
  };
  await says("ok");
  await change("src/create-app.ts", 'c.text("ok")', 'c.text(process.env.GREETING ?? "none")');
  await says("none");
  await Bun.write(join(project, ".env"), "GREETING=hello\n");
  await says("hello");

  expect((await run(["run", "migration", "Add stars!"])).output).toContain("_add_stars.sql");
  const files = await readdir(join(project, "migrations"));
  const added = files.find((name) => name.endsWith("_add_stars.sql"))!;
  await Bun.write(
    join(project, "migrations", added),
    "CREATE TABLE stars (n INTEGER); INSERT INTO stars VALUES (5);",
  );
  await change(
    "src/create-app.ts",
    "SELECT 1`",
    "SELECT n FROM stars`.then(([row]) => (process.env.GREETING = String(row.n)))",
  );
  await says("5");

  program.kill("SIGINT");
  expect(await program.exited).toBe(0);
  await reading;
}, 40_000);

describe("add accounts", () => {
  let withPage: string;
  const add = (cwd: string) => run([MORADON, "add", "accounts"], cwd);
  const copy = async (from: string, name: string) => {
    await cp(from, join(folder, name), { recursive: true, verbatimSymlinks: true });
    return join(folder, name);
  };

  beforeAll(async () => {
    withPage = (await make("bare", "--page", "react")).path;
  }, 60_000);

  test("keeps what was changed, and people can sign up after", async () => {
    const path = await copy(withPage, "edited");
    const file = join(path, "src/create-app.ts");
    const text = (await Bun.file(file).text())
      .replace(
        "(database: Database, bus?: PostgresBus)",
        `(\n  database: Database, // (the one
  bus?: PostgresBus,\n  greet: (name: string) => string = (name) => \`hi) \${name}\`,\n)`,
      )
      .replace(
        '    .route("/api/notes"',
        '    .get("/greet", (c) => c.text(greet("Ada")))\n    .route("/api/notes"',
      );
    await Bun.write(file, text);
    await Bun.write(
      join(path, "test/accounts.test.ts"),
      `import { expect, test } from "bun:test";
import { Database, Jobs } from "moradon";
import { Outbox, visitor } from "moradon/testing";
import { createApp } from "../src/create-app.ts";

test("sign up", async () => {
  const url = "sqlite://:memory:";
  const database = new Database(url, { migrations: new URL("../migrations/", import.meta.url) });
  const mailer = new Outbox();
  const greet = (name: string) => name;
  const app = createApp(database, undefined, greet, { mailer, origin: "http://localhost" });
  const ada = visitor(app);
  expect((await ada.get("/greet")).body).toBe("Ada");
  await app["~start"]();
  await ada.post("/api/account/sign-up", { json: { email: "ada@example.com" } });
  while (mailer.mails.length === 0) await Bun.sleep(5);
  const token = mailer.linkTo("ada@example.com").hash.slice(1);
  const json = { token, newPassword: "correct horse battery" };
  expect((await ada.post("/api/account/set-password", { json })).status).toBe(200);
  expect((await ada.get("/api/account")).status).toBe(200);
  await app["~stop"]();
});
`,
    );
    const { code, output } = await add(path);
    expect(code).toBe(0);
    expect(output).not.toContain("by hand");
    expect(output).toContain(".use(accounts.required)");
    expect(await read(path, "src/create-app.ts")).toContain('.get("/greet", (c) => c.text(greet("Ada")))');
    await passes(path);

    const again = await add(path);
    expect(again.code).toBe(1);
    expect(again.output).toContain("nothing was changed");
  }, 60_000);

  test("adds only the server's side where there is no page", async () => {
    const path = await copy(project, "service");
    const { code, output } = await add(path);
    expect(code).toBe(0);
    expect(output).not.toContain("by hand");
    expect(output).toContain("only the server's side was added");
    expect(output).toContain("/set-password#token");
    expect(await hasPage(path)).toBe(false);
    await passes(path);
  }, 60_000);

  test("leaves code alone that it doesn't know, and says what to do", async () => {
    const path = await copy(withPage, "unusual");
    const app = `${await read(path, "src/create-app.ts")}`.replace(
      "    .with(database)\n",
      "    .with(database).with(bus)\n",
    );
    await Bun.write(join(path, "src/create-app.ts"), app.replace('.page("/", page)', '.page("/home", page)'));
    const main = 'import "./other.ts";\n';
    await Bun.write(join(path, "src/page/main.tsx"), main);
    await rm(join(path, "compose.yaml"));
    const { code, output } = await add(path);
    expect(code).toBe(0);
    const steps = [...output.matchAll(/^\d+\. (.+)$/gm)].map(([, file]) => file!);
    expect(steps).toEqual(["src/create-app.ts", "compose.yaml", "src/create-app.ts", "src/page/main.tsx"]);
    expect(output).toContain("createAccounts(database, accountParts())");
    expect(await read(path, "src/page/main.tsx")).toBe(main);
    expect(await read(path, "src/create-app.ts")).not.toContain("accounts");
  }, 60_000);

  test("brings an older framework up to date", async () => {
    const path = await copy(withPage, "older");
    const old = join(path, "old");
    await mkdir(old);
    const [archive] = await readdir(join(path, "vendor"));
    await run(
      [
        "-e",
        `const { $ } = Bun; await $\`tar xzf \${process.argv[1]} -C \${process.argv[2]}\`;
       await Bun.write(process.argv[2] + "/package/src/index.ts", "export const isOld = true;");
       await $\`tar czf \${process.argv[1]} -C \${process.argv[2]} package\`;`,
        join(path, "vendor", archive!),
        old,
      ],
      path,
    );
    await rm(old, { recursive: true });
    expect((await run(["install", "--force"], path)).code).toBe(0);
    expect(await read(path, "node_modules/moradon/src/index.ts")).toContain("isOld");
    const { code, output } = await add(path);
    expect(code).toBe(0);
    expect(output).toContain("vendor/ (this version of moradon)");
    await passes(path);
  }, 60_000);

  test("only works in a project", async () => {
    expect((await add(folder)).output).toContain("there is no package.json");
    expect((await run([MORADON, "add", "blog"])).output).toContain('there is only "moradon add accounts"');
  });
});
