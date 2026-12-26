/**
 * Copies the database each day while the app goes on, and keeps the last 14 copies. They are on the same disk, so
 * also copy them to another place now and then.
 */
import { Database } from "bun:sqlite";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

const KEEP = 14;
const DAY_MS = 24 * 3600 * 1000;

const [file, folder] = process.argv.slice(2);
if (!file || !folder) throw new Error("usage: bun backup.ts <database> <folder>");

async function backUp(file: string, folder: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  const target = join(folder, `${new Date().toISOString().slice(0, 10)}.db`);
  // Under another name until it is complete.
  const part = `${target}.part`;
  await rm(part, { force: true });
  using database = new Database(file, { readonly: true, strict: true });
  database.run("PRAGMA busy_timeout = 10000");
  database.run("VACUUM INTO ?", [part]);
  await rename(part, target);
  const copies = (await readdir(folder)).filter((name) => name.endsWith(".db")).sort();
  await Promise.all(copies.slice(0, -KEEP).map((name) => rm(join(folder, name))));
  return target;
}

process.on("SIGTERM", () => process.exit(0));
for (;;) {
  try {
    console.log(`backed up to ${await backUp(file, folder)}`);
  } catch (error) {
    console.error("the backup failed", error);
  }
  await Bun.sleep(DAY_MS);
}
