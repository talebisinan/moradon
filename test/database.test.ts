import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { App, Database, isDuplicate, serve } from "../src/index.ts";

/** Such as `postgres://user@localhost/test`. Without it, PostgreSQL isn't tested. */
const POSTGRES_URL = process.env.TEST_POSTGRES_URL;
const TABLES = "moradon_test_notes, moradon_test_users, moradon_migrations";

const folder = mkdtempSync(join(tmpdir(), "moradon-test-"));
afterAll(() => rmSync(folder, { recursive: true }));
let count = 0;
const newPath = (name: string) => join(folder, `${++count}`, name);

function writeMigrations(files: Record<string, string>): string {
  const path = newPath("migrations");
  mkdirSync(path, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(path, name), text);
  return path;
}

const USERS = "CREATE TABLE moradon_test_users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);";
const FAILURE = new Error("changed my mind");
const fail = () => {
  throw FAILURE;
};

const URLS: Record<string, () => string> = {
  SQLite: () => `sqlite://${newPath("data.db")}`,
  ...(POSTGRES_URL && { PostgreSQL: () => POSTGRES_URL }),
};

describe.each(Object.keys(URLS))("a database in %s", (kind) => {
  let url: string;
  beforeEach(async () => {
    url = URLS[kind]!();
    if (kind !== "PostgreSQL") return;
    await using database = new Database(url);
    await database.sql.unsafe(`DROP TABLE IF EXISTS ${TABLES}`);
  });
  const open = () => new Database(url, { migrations: writeMigrations({ "001_users.sql": USERS }) });
  const namesIn = async ({ sql }: Database) =>
    (await sql<{ name: string }>`SELECT name FROM moradon_test_users ORDER BY id`).map(({ name }) => name);

  test("runs statements with values, rows, lists and parts", async () => {
    await using database = open();
    const { sql } = database;
    const users = [
      { id: 1, name: "Ada'; --" },
      { id: 2, name: "Bob" },
      { id: 3, name: "Cy" },
    ];
    expect((await sql`INSERT INTO moradon_test_users ${sql(users)}`).count).toBe(3);
    const where = sql`WHERE id IN ${sql([1, 3])}`;
    expect([...(await sql`SELECT * FROM moradon_test_users ${where} ORDER BY id`)]).toEqual([
      users[0]!,
      users[2]!,
    ]);
    const changed =
      await sql`UPDATE moradon_test_users SET ${sql({ name: "Di", id: 9 }, "name")} WHERE id = 2`;
    expect(changed.count).toBe(1);
    expect(await namesIn(database)).toEqual(["Ada'; --", "Di", "Cy"]);
  });

  test("runs a statement once, however often it is awaited", async () => {
    await using database = open();
    const insert = database.sql`INSERT INTO moradon_test_users ${database.sql({ id: 1, name: "Ada" })}`;
    await insert;
    await insert;
    expect(await namesIn(database)).toEqual(["Ada"]);
  });

  test("undoes a transaction without what others do meanwhile", async () => {
    await using database = open();
    const { sql } = database;
    const undone = database.transaction(async () => {
      await sql`INSERT INTO moradon_test_users VALUES (1, 'undone')`;
      await Bun.sleep(30);
      fail();
    });
    await Bun.sleep(10);
    const [, , seen] = await Promise.all([
      undone.catch((error) => expect(error).toBe(FAILURE)),
      sql`INSERT INTO moradon_test_users VALUES (2, 'kept')`,
      namesIn(database),
    ]);
    expect(seen).not.toContain("undone");
    expect(await namesIn(database)).toEqual(["kept"]);
  });

  test("runs many transactions at once", async () => {
    await using database = open();
    const { sql } = database;
    await sql`INSERT INTO moradon_test_users VALUES (0, '0')`;
    const lock = sql.unsafe(database.adapter === "postgres" ? "FOR UPDATE" : "");
    const increase = async () => {
      const [row] = await sql`SELECT name FROM moradon_test_users WHERE id = 0 ${lock}`;
      await sql`UPDATE moradon_test_users SET name = ${String(Number(row.name) + 1)} WHERE id = 0`;
    };
    await Promise.all(Array.from({ length: 50 }, () => database.transaction(increase)));
    expect(await namesIn(database)).toEqual(["50"]);
  });

  test("undoes only the inner transaction", async () => {
    await using database = open();
    const { sql } = database;
    await database.transaction(async () => {
      await sql`INSERT INTO moradon_test_users VALUES (1, 'Ada')`;
      const taken = database.transaction(() => sql`INSERT INTO moradon_test_users VALUES (2, 'Ada')`);
      const failure = await Promise.resolve(taken).catch((error) => error);
      expect(isDuplicate(failure)).toBe(true);
      await Promise.all(
        [3, 4].map((id) =>
          database
            .transaction(async () => {
              await sql`INSERT INTO moradon_test_users VALUES (${id}, ${`user ${id}`})`;
              if (id === 3) await Bun.sleep(5).then(fail);
            })
            .catch(() => {}),
        ),
      );
    });
    expect(await namesIn(database)).toEqual(["Ada", "user 4"]);
  });

  test("keeps nothing of a transaction in which a statement failed", async () => {
    await using database = open();
    const { sql } = database;
    const done = database.transaction(async () => {
      await sql`INSERT INTO moradon_test_users VALUES (1, 'Ada')`;
      await sql`INSERT INTO moradon_test_users VALUES (2, 'Ada')`.catch(() => {});
    });
    await expect(done).rejects.toThrow("a statement in it failed");
    expect(await namesIn(database)).toEqual([]);
  });

  test("refuses statements of a transaction that is over", async () => {
    await using database = open();
    let late: Promise<unknown> | undefined;
    await database.transaction(() => {
      late = Bun.sleep(5).then(() => namesIn(database));
      late.catch(() => {});
    });
    await expect(late!).rejects.toThrow("the transaction has ended");
  });

  test("migrates once, however many start at the same time", async () => {
    const migrations = writeMigrations({
      "10_index.sql": "CREATE INDEX moradon_test_names ON moradon_test_users (name);",
      "9_users.sql": `${USERS}\nINSERT INTO moradon_test_users VALUES (1, 'a;b'); -- both;\n`,
    });
    const databases = Array.from({ length: 8 }, () => new Database(url, { migrations }));
    await Promise.all(databases.map((database) => database.start()));
    expect(await namesIn(databases[0]!)).toEqual(["a;b"]);
    await Promise.all(databases.map((database) => database.stop()));
  });

  test("undoes a migration that fails, and tries it again next time", async () => {
    const broken = {
      "0_empty.sql": "-- to do\n\n",
      "1_users.sql": USERS,
      "2_more.sql": "CREATE TABLE moradon_test_notes (id INTEGER); SELEC;",
    };
    await using first = new Database(url, { migrations: writeMigrations(broken) });
    await expect(first.start()).rejects.toThrow("migration 2_more.sql failed");
    const fixed = { ...broken, "2_more.sql": "CREATE TABLE moradon_test_notes (id INTEGER);" };
    await using second = new Database(url, { migrations: writeMigrations(fixed) });
    expect([...(await second.sql`SELECT * FROM moradon_test_notes`)]).toEqual([]);
    expect((await second.sql`SELECT * FROM moradon_migrations`).length).toBe(2);
  });

  test("notices that a migration was changed, but not that one is unknown", async () => {
    await open().start();
    const changed = writeMigrations({ "001_users.sql": `${USERS} ` });
    await using database = new Database(url, { migrations: changed });
    await expect(database.start()).rejects.toThrow("001_users.sql was changed after it ran");
    await using older = new Database(url, { migrations: writeMigrations({ "readme.txt": "" }) });
    await older.start();
  });

  test("runs nothing once it has stopped, but ends what is under way", async () => {
    const database = open();
    const slow = database.transaction(async () => {
      await Bun.sleep(20);
      await database.sql`INSERT INTO moradon_test_users VALUES (1, 'Ada')`;
    });
    await Bun.sleep(5);
    await database.start();
    await Bun.sleep(5);
    await database.stop();
    await slow;
    await expect(namesIn(database)).rejects.toThrow("closed");
    await using again = open();
    expect(await namesIn(again)).toEqual(["Ada"]);
  });
});

describe("SQLite", () => {
  test("checks foreign keys, except while a migration replaces a table", async () => {
    const files = {
      "1.sql": "",
      "1_tables.sql": `${USERS} INSERT INTO moradon_test_users VALUES (1, 'Ada');
        CREATE TABLE notes (user_id INTEGER REFERENCES moradon_test_users ON DELETE CASCADE);
        INSERT INTO notes VALUES (1);`,
      "2_replace.sql": `CREATE TABLE new (id INTEGER PRIMARY KEY, name TEXT);
        INSERT INTO new SELECT * FROM moradon_test_users; DROP TABLE moradon_test_users;
        ALTER TABLE new RENAME TO moradon_test_users;`,
    };
    const { "1.sql": _, ...good } = files;
    await using database = new Database("sqlite://:memory:", { migrations: writeMigrations(good) });
    expect((await database.sql`SELECT * FROM notes`).length).toBe(1);
    await expect(database.sql`INSERT INTO notes VALUES (2)`.then()).rejects.toThrow("FOREIGN KEY");
    await using bad = new Database("sqlite://:memory:", { migrations: writeMigrations(files) });
    await expect(bad.start()).rejects.toThrow("1.sql has to be like");
  });

  test("waits for another process without blocking this one", async () => {
    const path = newPath("shared.db");
    await using database = new Database(`sqlite://${path}`);
    await database.sql`CREATE TABLE notes (text TEXT)`;
    const other = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const db = new (require("bun:sqlite").Database)(${JSON.stringify(path)});
         db.run("BEGIN IMMEDIATE"); console.log("locked"); await Bun.sleep(300);
         db.run("INSERT INTO notes VALUES ('theirs')"); db.run("COMMIT");`,
      ],
      { stdout: "pipe" },
    );
    await other.stdout.getReader().read();
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    await Promise.all([
      database.sql`INSERT INTO notes VALUES ('one')`,
      database.transaction(() => database.sql`INSERT INTO notes VALUES ('two')`),
    ]);
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(20);
    expect((await database.sql`SELECT * FROM notes`).length).toBe(3);
  });
});

describe("statements in SQLite", () => {
  test("can be written in all the ways that Bun's own have", async () => {
    await using database = new Database("sqlite://:memory:");
    const { sql } = database;
    await sql`CREATE TABLE t (id INTEGER PRIMARY KEY, a, b DEFAULT 'none')`;
    await sql`INSERT INTO t ${sql([
      { id: 1, a: "x" },
      { id: 2, a: null, b: "y" },
    ])}`;
    await sql`INSERT INTO t ${sql({ id: 3, a: true, b: undefined })}`;
    expect([...(await sql`SELECT * FROM t`)]).toEqual([
      { id: 1, a: "x", b: null },
      { id: 2, a: null, b: "y" },
      { id: 3, a: 1, b: "none" },
    ]);
    const set = sql({ a: "z", b: undefined });
    expect(
      (await sql`UPDATE t SET ${set} WHERE id IN ${sql([{ id: 1 }, { id: 3 }] as object, "id")}`).count,
    ).toBe(2);
    expect((await sql`SELECT * FROM t WHERE id IN ${sql([])}`).length).toBe(0);
    const order = sql.unsafe("id DESC");
    const rows = await sql`SELECT id FROM t WHERE a = ${"z"} ${sql`AND id > ${0}`} ORDER BY ${order}`;
    expect(rows.map(({ id }) => id)).toEqual([3, 1]);
    expect(await sql.unsafe("SELECT ? AS x, ';' AS y; -- a; b", [7])).toMatchObject([{ x: 7, y: ";" }]);
    for (const value of [new Date(), [1], { a: 1 }]) {
      await expect(sql`SELECT ${value}`.then()).rejects.toThrow("a value for SQLite has to be");
    }
  });

  test("see a table as it is after it has changed", async () => {
    const url = `sqlite://${newPath("changed.db")}`;
    await using database = new Database(url);
    await using other = new Database(url);
    await database.sql`CREATE TABLE t (a)`;
    await database.sql`INSERT INTO t VALUES (1)`;
    const read = async () => [...(await database.sql`SELECT * FROM t`)];
    expect(await read()).toEqual([{ a: 1 }]);
    await other.sql`ALTER TABLE t ADD COLUMN b DEFAULT 2`;
    expect(await read()).toEqual([{ a: 1, b: 2 }]);
    await other.sql`DROP TABLE t`;
    await expect(read()).rejects.toThrow("no such table");
  });

  test("stay ready only up to a limit", async () => {
    await using database = new Database("sqlite://:memory:");
    for (let i = 0; i < 1200; i++) {
      expect(await database.sql.unsafe(`SELECT ${i % 700} AS n`)).toMatchObject([{ n: i % 700 }]);
    }
  });

  test("that only read don't wait for a transaction, and don't see it", async () => {
    await using database = new Database(`sqlite://${newPath("aside.db")}`);
    const { sql } = database;
    await sql`CREATE TABLE t (a)`;
    const count = async () => (await sql`SELECT * FROM t`).length;
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { promise: entered, resolve: enter } = Promise.withResolvers<void>();
    const transaction = database.transaction(async () => {
      await sql`INSERT INTO t VALUES (1)`;
      expect(await count()).toBe(1);
      enter();
      await held;
    });
    await entered;
    expect(await count()).toBe(0);
    let hasFailed = false;
    const wrong = sql`SELECT * FROM nothing`.catch(() => (hasFailed = true));
    await Bun.sleep(5);
    expect(hasFailed).toBe(false);
    release();
    await Promise.all([transaction, wrong]);
    expect(await count()).toBe(1);
  });

  test("don't go by Bun's own connection, which there is for a file", async () => {
    await using database = new Database(`sqlite://${newPath("own.db")}`);
    await database.sql`CREATE TABLE t (a)`;
    expect((await database.connection`SELECT * FROM t`).length).toBe(0);
    expect(() => new Database("sqlite://:memory:").connection).toThrow("in memory");
  });
});

test("an app starts what it needs in order, and stops it in the opposite one", async () => {
  const log: string[] = [];
  const resource = (name: string) => ({
    start: () => log.push(`start ${name}`),
    stop: () => log.push(`stop ${name}`),
  });
  const shared = resource("a");
  const part = new App().with(shared).with(resource("b"));
  const app = new App()
    .with(shared)
    .route("/part", part)
    .onStop(() => void log.push("handler"));
  const running = await serve(app, { port: 0, signals: false });
  expect(log.splice(0)).toEqual(["start a", "start b"]);
  await running.stop();
  expect(log.splice(0)).toEqual(["handler", "stop b", "stop a"]);
  const broken = new App().with(shared).with({ start: fail });
  await expect(serve(broken, { port: 0, signals: false })).rejects.toBe(FAILURE);
  expect(log).toEqual(["start a", "stop a"]);
});

test("only a connection to PostgreSQL can be shared", async () => {
  await using sqlite = new SQL("sqlite://:memory:");
  expect(() => new Database(sqlite)).toThrow("PostgreSQL");
});

test.skipIf(!POSTGRES_URL)("a connection of the app can be shared, and stays open", async () => {
  await using own = new SQL(POSTGRES_URL!, { max: 2 });
  await own.unsafe(`DROP TABLE IF EXISTS ${TABLES}`);
  const database = new Database(own, { migrations: writeMigrations({ "001_users.sql": USERS }) });
  expect(database.connection).toBe(own);
  await database.transaction(async () => {
    await database.sql`INSERT INTO moradon_test_users ${database.sql({ id: 1, name: "Ada" })}`;
  });
  await database.stop();
  await expect(database.start()).rejects.toThrow("closed");
  expect([...(await own`SELECT name FROM moradon_test_users`)]).toEqual([{ name: "Ada" }]);
});
