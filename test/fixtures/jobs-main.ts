/** One of several processes that do the same jobs, for the tests to kill. */
import { Database, Jobs } from "../../src/index.ts";

const database = new Database(process.argv[2]!);
const { sql } = database;
const jobs = new Jobs({ database, concurrency: 5 });
const note = (what: string) =>
  sql`INSERT INTO moradon_test_notes (what, pid, at) VALUES (${what}, ${process.pid}, ${Date.now()})`;

jobs.define("count", async (n: number) => {
  await note(`count ${n}`);
  await Bun.sleep(1);
});
jobs.define("hold", async (_: undefined, { attempt, signal }) => {
  await note(`hold ${attempt}`);
  if (attempt === 1) await new Promise((resolve) => signal.addEventListener("abort", resolve));
});
jobs.every("tick", { minutes: 1 / 60 }, () => note("tick"));

await database.start();
await jobs.start();
console.log("ready");
process.on("SIGTERM", async () => {
  await jobs.stop();
  await database.stop();
  process.exit(0);
});
