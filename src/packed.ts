/** What `moradon build` has put into the executable that this runs in. */
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export interface Packed {
  /** Where the files of the project are within the executable. */
  readonly root: string;
  /** Where the pages are that were built with it. */
  readonly pages: string;
}

let packed: Packed | undefined;

/** The first thing that an executable does. */
export function runPacked(contents: Packed): void {
  packed = contents;
  preferLoops();
}

/** Has Zod check values without writing functions for that, which nothing would compile here. */
function preferLoops(): void {
  // What `z.config({ jitless: true })` sets, for every copy of Zod and before any is loaded.
  const zod = globalThis as { __zod_globalConfig?: { jitless?: boolean } };
  zod.__zod_globalConfig = { jitless: true, ...zod.__zod_globalConfig };
}

/** Nothing if the app runs from its source, as it does with `bun src/main.ts`. */
export const packedApp = (): Packed | undefined => packed;

/** Finds a folder of the project, which is in the executable if it was packed with `--asset`. */
export function projectFolder(folder: string): string {
  if (!packed || isAbsolute(folder)) return folder;
  const inside = join(packed.root, folder);
  return existsSync(inside) ? inside : folder;
}
