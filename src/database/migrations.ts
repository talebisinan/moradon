import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Sql } from "./query.ts";

/** A change of the database's tables, which runs once. */
export interface Migration {
  readonly name: string;
  readonly text: string;
}

const ONLY_COMMENTS = /^(?:\s|--[^\n]*(?:\n|$))*$/;

const NAME = /^(\d+)[-_].+\.sql$/;

/** Finds the migrations in a folder, in the order of the numbers that their names start with. */
export async function readMigrations(folder: URL | string): Promise<Migration[]> {
  const path = typeof folder === "string" ? folder : fileURLToPath(folder);
  const files = (await readdir(path)).filter((name) => name.endsWith(".sql"));
  const numberOf = (name: string) => {
    const number = NAME.exec(name)?.[1];
    if (number === undefined) throw new Error(`the name of migration ${name} has to be like 001_users.sql`);
    return BigInt(number);
  };
  const numbered = files.map((name) => ({ name, number: numberOf(name) }));
  numbered.sort((a, b) => Number(a.number - b.number) || (a.name < b.name ? -1 : 1));
  const migrations = await Promise.all(
    // Git may change the ends of lines.
    numbered.map(async ({ name }) => ({
      name,
      text: (await Bun.file(`${path}/${name}`).text()).replaceAll("\r\n", "\n"),
    })),
  );
  // A new one that nobody has filled in yet would count as done otherwise.
  return migrations.filter(({ text }) => !ONLY_COMMENTS.test(text));
}

const hash = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

/** Has a transaction that no other process can have at the same time. */
type InTurn = (task: () => Promise<void>) => Promise<void>;

/**
 * Runs the migrations that haven't run yet, each in a transaction. Any number of processes may do this at once.
 * The table may have migrations that aren't in the list, since a newer version of the app may be starting.
 */
export async function migrate(sql: Sql, migrations: readonly Migration[], inTurn: InTurn): Promise<void> {
  for (const { name, text } of migrations) {
    await inTurn(async () => {
      await sql`CREATE TABLE IF NOT EXISTS moradon_migrations (
        name TEXT PRIMARY KEY, hash TEXT NOT NULL, applied_at BIGINT NOT NULL)`;
      const [done] = await sql<{ hash: string }>`SELECT hash FROM moradon_migrations WHERE name = ${name}`;
      if (done) {
        if (done.hash === hash(text)) return;
        throw new Error(
          `migration ${name} was changed after it ran here. Undo that and add another migration, or delete the database if it's only for development`,
        );
      }
      try {
        await sql.unsafe(text);
      } catch (error) {
        throw new Error(`migration ${name} failed: ${(error as Error).message}`, { cause: error });
      }
      await sql`
        INSERT INTO moradon_migrations (name, hash, applied_at) VALUES (${name}, ${hash(text)}, ${Date.now()})`;
    });
  }
}
