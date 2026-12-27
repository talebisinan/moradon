# Database

## Example: todos in SQLite

A migration makes the table, and a route writes to it. To run it, [install Moradon and Zod](getting-started.md#install) in a folder and add these files:

```sql
-- migrations/001_todos.sql
CREATE TABLE todos (id TEXT PRIMARY KEY, text TEXT NOT NULL);
```

```ts
// app.ts
import { App, type Database } from "moradon";
import { z } from "zod";

const NewTodo = z.object({ text: z.string().min(1) });

export function createApp(database: Database) {
  const { sql } = database;
  return new App()
    .with(database)
    .get("/todos", async (c) => c.json(await sql<{ id: string; text: string }>`SELECT * FROM todos`))
    .post("/todos", { json: NewTodo }, async (c) => {
      const todo = { id: crypto.randomUUID(), text: c.req.valid("json").text };
      await sql`INSERT INTO todos ${sql(todo)}`;
      return c.json(todo, 201);
    });
}
```

```ts
// main.ts
import { Database, serve } from "moradon";
import { createApp } from "./app.ts";

const migrations = new URL("./migrations/", import.meta.url);
await serve(createApp(new Database("sqlite://data/app.db", { migrations })));
```

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { Database } from "moradon";
import { visitor } from "moradon/testing";
import { createApp } from "./app.ts";

test("a todo is kept", async () => {
  const migrations = new URL("./migrations/", import.meta.url);
  const database = new Database("sqlite://:memory:", { migrations });
  const api = visitor(createApp(database));
  await api.post("/todos", { json: { text: "water the plants" } });
  expect((await api.get("/todos")).body).toMatchObject([{ text: "water the plants" }]);
  await database.stop();
});
```

`bun test` runs the test, and `bun main.ts` serves the app at http://localhost:3000.

## Statements, transactions and migrations

```ts
const database = new Database("sqlite://data/app.db", {
  // or postgres://…
  migrations: new URL("../migrations/", import.meta.url),
});
const { sql } = database;

const [user] = await sql<User>`SELECT * FROM users WHERE id = ${id}`;
await sql`INSERT INTO users ${sql({ id, name })}`;

await database.transaction(async () => {
  await orders.add(order); // both count, or neither
  await stock.take(order.items);
});

app.with(database); // connects before the app takes requests, and closes at the end
```

- **What stands in `${}` is always a value**, never SQL. A part of a statement can be put in as `` sql`…` ``.
- **A transaction covers all that its function calls**, so repositories don't have to pass it around. Transactions can be in others, and then only the inner one is undone if it fails. If a statement in one fails, nothing of it is kept.
- **Migrations** are files such as `001_users.sql`. Each runs once, in a transaction, before the first statement. Any number of processes may start at the same time. `moradon migration add-users` makes a new file. One that ran already can't be changed.
- `isDuplicate(error)` tells whether a unique value was taken.
- **SQLite** works well with several processes on one machine. It is set up for that, and checks foreign keys. Transactions run one after the other, so keep them short. A `SELECT` doesn't wait for them, and sees the data as it was before. Statements stay prepared, by `bun:sqlite`. Bun's own `SQL` has a trap here: statements of other requests become a part of whatever transaction is open, and are undone with it. `Database` has them wait instead.
- `database.connection` is Bun's own `SQL`, for what `sql` doesn't have. With SQLite it's a second connection to the same file, so only read by it. A database in memory has none.
- PostgreSQL gives `BIGINT` as text, and SQLite gives a `BOOLEAN` as 0 or 1.

`app.with` takes anything that has `start` or `stop`, and `app.onStop` a function. What was added last stops first.
