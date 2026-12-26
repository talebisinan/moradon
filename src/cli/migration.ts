import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { UsageError } from "./usage-error.ts";

/** Makes an empty migration, and gives its path. The name starts with the time, so that branches don't clash. */
export async function addMigration(name: string, folder: string, now = new Date()): Promise<string> {
  const words = name.toLowerCase().match(/[a-z0-9]+/g);
  if (!words) throw new UsageError("the name needs letters or digits, such as add-users");
  const time = now.toISOString().replace(/\D/g, "").slice(0, 14);
  const path = join(folder, `${time}_${words.join("_")}.sql`);
  await mkdir(folder, { recursive: true });
  await Bun.write(path, "-- This runs once, before the app starts. Don't change it after that.\n");
  return path;
}
