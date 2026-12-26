/** What building pages gives. */
import { exists, mkdir, readdir, rename } from "node:fs/promises";
import { join } from "node:path";

/** Where pages find what they load. */
export const ASSETS_PATH = "/_moradon/";

/** Where `moradon build --pages` leaves pages, for `bun src/main.ts` to find. */
export const PAGES_FOLDER = "dist/pages";

/** The file in a folder with built pages that lists them. */
export const INDEX = "pages.json";

export interface BuiltPages {
  /** The HTML of each page, by the path of its file in the project. */
  readonly pages: Readonly<Record<string, string>>;
  /** Hashes of the files that they were built from, or null for one that wasn't there. */
  readonly inputs: Readonly<Record<string, string | null>>;
}

export async function readBuiltPages(folder: string): Promise<BuiltPages | undefined> {
  const index = Bun.file(join(folder, INDEX));
  return (await index.exists()) ? index.json() : undefined;
}

/** Copies what pages load, into a folder that other processes may use and fill at the same time. */
export async function copyAssets(from: string, to: string): Promise<void> {
  if (from === to) return;
  await mkdir(to, { recursive: true });
  const names = (await readdir(from)).filter((name) => name !== INDEX);
  await Promise.all(
    names.map(async (name) => {
      // A name has a hash of the content, so a file that is there is the same.
      if (!(await exists(join(to, name)))) await writeWhole(join(to, name), Bun.file(join(from, name)));
    }),
  );
}

/** Writes a file so that no other process sees half of it. */
export async function writeWhole(path: string, content: Blob): Promise<void> {
  const unfinished = `${path}.${crypto.randomUUID()}`;
  await Bun.write(unfinished, content);
  await rename(unfinished, path);
}
