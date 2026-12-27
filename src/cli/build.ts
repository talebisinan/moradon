/** Makes an app ready for production ahead of time: its pages, and all of it as one executable. */
import { chmod, exists, rename, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { BunPlugin } from "bun";
import { PAGES_FOLDER } from "../serving/built-pages.ts";
import { writePages } from "../serving/page-builder.ts";
import { readDescription } from "./packages.ts";
import { UsageError } from "./usage-error.ts";

export interface BuildOptions {
  /** The program that calls `serve`. */
  readonly file: string;
  /** Files and folders that the app reads while it runs, besides `migrations`. */
  readonly assets: readonly string[];
}

const FOLDER = "dist";
const MIGRATIONS = "migrations";
const OLDEST_BUN = "1.5.0";

/** A package that most apps don't have, so the framework loads it in a way that no compiler sees. */
interface OptionalPackage {
  readonly name: string;
  /** The modules of the framework that need it, or none if it is loaded by its name. */
  readonly neededBy: readonly string[];
  /** Files of the package that it reads itself. */
  readonly files?: string;
}

const OPTIONAL_PACKAGES: readonly OptionalPackage[] = [
  { name: "nodemailer", neededBy: [] },
  { name: "shm-transport", neededBy: ["shm/door.ts", "shm/shared-listener.ts"], files: "lib/*.node" },
];

/** The parts of the framework that an executable never needs, since its pages are built. */
const LEFT_OUT = /[\\/]serving[\\/]page-builder\.ts$/;

/** Builds only the pages, so that `bun src/main.ts` doesn't have to. Gives how many there are. */
export async function buildPagesOf(file: string): Promise<number> {
  await checkProgram(file);
  const pages = await findPages([file, ...(await modulesOf(file))]);
  await keepOutOfGit();
  await writePages(pages, PAGES_FOLDER);
  return pages.length;
}

/**
 * Compiles the app to machine code, packs it with Bun's runtime, its pages and migrations into one file, and gives
 * the path of that.
 */
export async function buildExecutable({ file, assets }: BuildOptions): Promise<string> {
  await checkProgram(file);
  if (Bun.semver.order(Bun.version, OLDEST_BUN) < 0) {
    throw new UsageError(`moradon build needs Bun ${OLDEST_BUN} or later, and this is ${Bun.version}`);
  }
  await buildPagesOf(file);
  const description = await readDescription(".");
  const outfile = join(FOLDER, basename(description.name ?? resolve(".")));
  const entry = join(FOLDER, `entry-${crypto.randomUUID()}.ts`);
  // One that runs keeps its file this way, and nobody starts half of a new one.
  const unfinished = `${outfile}.${crypto.randomUUID()}`;
  const packed = [];
  for (const path of [MIGRATIONS, PAGES_FOLDER]) if (await exists(path)) packed.push(path);
  const optional = await optionalParts();
  const served = await modulesOf(file);
  const modules = [...new Set([...served, ...(await threadModules([file, ...served]))])];
  try {
    await Bun.write(entry, entryFor(file));
    const { success, logs } = await Bun.build({
      entrypoints: [entry, ...modules, ...optional.modules].map(asEntry),
      root: ".",
      target: "bun",
      plugins: [leaveOut, namePages()],
      throw: false,
      compile: {
        outfile: unfinished,
        assets: [...packed, ...optional.files, ...assets],
        // As `bun src/main.ts` does.
        autoloadDotenv: true,
        autoloadBunfig: false,
        aot: true,
      },
    });
    for (const log of logs) if (!success || isForTheApp(log)) console.error(log);
    if (!success) throw new UsageError("the app wasn't built");
    await chmod(unfinished, 0o755);
    await rename(unfinished, outfile);
  } finally {
    await Promise.all([rm(entry, { force: true }), rm(unfinished, { force: true })]);
  }
  return outfile;
}

/** Where the project's own copy of the framework is. An app is only an `App` for the copy that it uses. */
const framework = () => dirname(Bun.resolveSync("moradon", process.cwd()));

/** The first module of the executable, which is the program of its workers too. */
function entryFor(file: string): string {
  const load = (path: string) => `await import(${JSON.stringify(asEntry(relative(FOLDER, path)))})`;
  const inFramework = (path: string) => JSON.stringify(relative(FOLDER, join(framework(), path)));
  return `// Made by \`moradon build\`.
import { fileURLToPath } from "node:url";
import { GUARD_VARIABLE, HUB_VARIABLE } from ${inFramework("cluster/protocol.ts")};
import { runPacked } from ${inFramework("packed.ts")};

const root = fileURLToPath(new URL("../", import.meta.url));
runPacked({ root, pages: \`\${root}${PAGES_FOLDER}\` });
if (process.env[GUARD_VARIABLE]) ${load(join(framework(), "cluster/guard.ts"))};
else if (process.env[HUB_VARIABLE]) ${load(join(framework(), "cluster/worker.ts"))};
else ${load(file)};
`;
}

const asEntry = (path: string) => (path.startsWith(".") || path.startsWith("/") ? path : `./${path}`);

/** Finds the modules that a program names for `serve`, as in `new URL("./app.ts", import.meta.url)`. */
async function modulesOf(file: string): Promise<string[]> {
  const urls = /new URL\(\s*(["'`])(\.{1,2}\/[^"'`]+\.[cm]?[jt]sx?)\1\s*,\s*import\.meta\.url\s*,?\s*\)/g;
  const names = [...(await Bun.file(file).text()).matchAll(urls)].map(([, , name]) => name!);
  return [...new Set(names)].map((name) => join(dirname(file), name));
}

/** Finds the modules that the app names for `Threads`, and the program of a thread, which goes with them. */
async function threadModules(entrypoints: readonly string[]): Promise<string[]> {
  const { success, metafile } = await Bun.build({
    entrypoints: entrypoints.map(asEntry),
    root: ".",
    target: "bun",
    packages: "external",
    metafile: true,
    throw: false,
    plugins: [namePages()],
  });
  // The build after this says what is wrong.
  if (!success) return [];
  const own = Object.keys(metafile!.inputs).filter((path) => /\.[cm]?[jt]sx?$/.test(path));
  const found: string[] = [];
  for (const path of own) {
    if (!(await exists(path)) || !/\bThreads\b/.test(await Bun.file(path).text())) continue;
    for (const module of await modulesOf(path)) if (await exists(module)) found.push(module);
  }
  return found.length > 0 ? [...found, join(framework(), "threads/program.ts")] : [];
}

/** Finds what the project has of the optional packages. */
async function optionalParts() {
  const modules: string[] = [];
  const files: string[] = [];
  for (const { name, neededBy, files: pattern } of OPTIONAL_PACKAGES) {
    const main = findPackage(name);
    if (!main) continue;
    modules.push(...(neededBy.length > 0 ? neededBy.map((path) => join(framework(), path)) : [main]));
    if (!pattern) continue;
    const folder = join("node_modules", name);
    for await (const path of new Bun.Glob(pattern).scan(folder)) files.push(join(folder, path));
  }
  return { modules, files };
}

function findPackage(name: string): string | undefined {
  try {
    return Bun.resolveSync(name, process.cwd());
  } catch {
    return undefined;
  }
}

/** Has a server get only the name of a page, instead of all that Bun makes of it. */
function namePages(onPage: (file: string) => void = () => {}): BunPlugin {
  const namespace = "moradon-page";
  return {
    name: "name pages",
    setup(build) {
      build.onResolve({ filter: /\.html$/ }, ({ path, importer }) => {
        const file = Bun.resolveSync(path, dirname(importer));
        onPage(file);
        return { path: file, namespace };
      });
      build.onLoad({ filter: /./, namespace }, ({ path }) => ({
        contents: `export default ${JSON.stringify({ index: relative(process.cwd(), path) })}`,
        loader: "js",
      }));
    },
  };
}

/** Goes through all that a server imports, to find its pages. */
async function findPages(entrypoints: readonly string[]): Promise<string[]> {
  const pages = new Set<string>();
  const { success, logs } = await Bun.build({
    entrypoints: entrypoints.map(asEntry),
    target: "bun",
    packages: "external",
    throw: false,
    plugins: [namePages((file) => pages.add(file))],
  });
  if (!success) {
    for (const log of logs) console.error(log);
    throw new UsageError("the app wasn't built");
  }
  return [...pages].sort();
}

const leaveOut: BunPlugin = {
  name: "leave out",
  setup(build) {
    build.onLoad({ filter: LEFT_OUT }, () => ({
      contents: `const missing = () => { throw new Error("this page wasn't there when the app was built"); };
export { missing as buildPages, missing as isCurrent };`,
      loader: "js",
    }));
  },
};

/** What the compiler can't see in the framework and its packages is taken care of here. */
function isForTheApp({ position }: BuildMessage | ResolveMessage): boolean {
  if (!position) return true;
  const own = [framework(), ...OPTIONAL_PACKAGES.map(({ name }) => resolve("node_modules", name))];
  return !own.some((folder) => resolve(position.file).startsWith(join(folder, "/")));
}

async function checkProgram(file: string): Promise<void> {
  if (!(await exists(file))) throw new UsageError(`there is no ${file} in ${process.cwd()}`);
}

const keepOutOfGit = () => Bun.write(join(FOLDER, ".gitignore"), "*\n");
