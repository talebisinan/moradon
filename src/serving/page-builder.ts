/** Bundles pages for production. An executable from `moradon build` has them already, so this isn't in it. */
import { mkdir, rm } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import type { BunPlugin } from "bun";
import { ASSETS_PATH, type BuiltPages, INDEX, writeCompressed, writeWhole } from "./built-pages.ts";

/** What a page depends on besides the files that it loads. */
const SETTINGS = ["bunfig.toml", "tsconfig.json"];

/**
 * Bundles pages, which are HTML files, into a folder that the processes of an app may share. The files of
 * another version stay, for the browsers that have its pages open.
 */
export async function buildPages(files: readonly string[], folder: string): Promise<BuiltPages> {
  await mkdir(folder, { recursive: true });
  const plugins = await loadPlugins();
  const built = await Promise.all(files.map((file) => buildPage(file, folder, plugins)));
  const inputs = new Set([...SETTINGS, ...built.flatMap(({ inputs }) => inputs)]);
  return {
    pages: Object.fromEntries(built.map(({ html }, i) => [relative(process.cwd(), files[i]!), html])),
    inputs: Object.fromEntries(
      await Promise.all([...inputs].sort().map(async (path) => [path, await hashOf(path)])),
    ),
  };
}

/** Builds pages for `moradon build`, instead of those that it has built before. */
export async function writePages(files: readonly string[], folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true });
  if (files.length === 0) return;
  await Bun.write(join(folder, INDEX), JSON.stringify(await buildPages(files, folder)));
}

/** Whether pages were built from the files that are here now. */
export async function isCurrent({ inputs }: BuiltPages): Promise<boolean> {
  const checks = Object.entries(inputs).map(async ([path, hash]) => (await hashOf(path)) === hash);
  return (await Promise.all(checks)).every(Boolean);
}

async function hashOf(path: string): Promise<string | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  return Bun.hash(await file.arrayBuffer()).toString(36);
}

async function buildPage(file: string, folder: string, plugins: BunPlugin[]) {
  const { outputs, metafile } = await Bun.build({
    entrypoints: [file],
    target: "browser",
    minify: true,
    splitting: true,
    metafile: true,
    publicPath: ASSETS_PATH,
    naming: "[name]-[hash].[ext]",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins,
  });
  const isPage = (path: string) => path.endsWith(".html");
  const assets = outputs.filter(({ path }) => !isPage(path));
  await Promise.all(
    assets.map(async (asset) => {
      const path = join(folder, asset.path);
      await writeCompressed(path, asset);
      await writeWhole(path, asset);
    }),
  );
  const html = await outputs.find(({ path }) => isPage(path))!.text();
  return { html, inputs: Object.keys(metafile!.inputs) };
}

/** Loads the plugins that `Bun.serve` would use, such as for Tailwind, from the project's `bunfig.toml`. */
async function loadPlugins(): Promise<BunPlugin[]> {
  const config = Bun.file("bunfig.toml");
  if (!(await config.exists())) return [];
  const { serve } = Bun.TOML.parse(await config.text()) as {
    serve?: { static?: { plugins?: readonly string[] } };
  };
  const names = serve?.static?.plugins ?? [];
  const folder = dirname(resolve("bunfig.toml"));
  return Promise.all(names.map(async (name) => (await import(Bun.resolveSync(name, folder))).default));
}
