# Database

Use SQLite or PostgreSQL with plain SQL. Moradon manages the connection, transactions and migrations. It isn't an ORM.

A database is optional. Routing, the typed client, WebSockets and rate limits work without one.

## Quick example

```sql
-- migrations/001_todos.sql
CREATE TABLE todos (id TEXT PRIMARY KEY, text TEXT NOT NULL);
```

```ts
// create-app.ts
import { App, type Database } from "moradon";
import { z } from "zod";

interface Todo {
  id: string;
  text: string;
}

const NewTodo = z.object({ text: z.string().min(1) });

export function createApp(database: Database) {
  const { sql } = database;
  return new App()
    .with(database)
    .get("/todos", async (c) => c.json(await sql<Todo>`SELECT * FROM todos`))
    .post("/todos", { json: NewTodo }, async (c, { json }) => {
      const todo = { id: crypto.randomUUID(), text: json.text };
      await sql`INSERT INTO todos ${sql(todo)}`;
      return c.json(todo, 201);
    });
}
```

```ts
// main.ts
import { Database, serve } from "moradon";
import { createApp } from "./create-app.ts";

const migrations = new URL("./migrations/", import.meta.url);
const database = new Database("sqlite://data/app.db", { migrations });

await serve(createApp(database), { port: 3000 });
```

Moradon creates the `data` folder if it doesn't exist. `.with(database)` connects and runs the migrations before the app accepts requests, and closes the connection when it stops.

The app is created by a function that takes the database, so that a [test](testing.md#test-with-a-database) can pass one in memory.

## Connect

| Database | URL |
| --- | --- |
| SQLite file | `sqlite://data/app.db` |
| SQLite in memory, for tests | `sqlite://:memory:` |
| PostgreSQL | `postgres://user:password@host/name` |

SQLite needs no server and works well for an app on one machine. Use PostgreSQL if the app runs on several.

Each process opens up to 10 connections to PostgreSQL. Change that with `new Database(url, { maxConnections: 20 })`.

## Queries

```ts
const users = await sql<User>`SELECT * FROM users WHERE age > ${age}`; // User[]
const [user] = await sql<User>`SELECT * FROM users WHERE id = ${id}`;  // User | undefined
```

Values in `${}` are sent separately from the SQL, so they can't cause SQL injection. `<User>` is the type of a row. It isn't checked against the database. Column names aren't converted, so a column `created_by` is `row.created_by`. For another name, write `SELECT created_by AS "createdBy"`.

`sql` can also be called as a function. It then turns an object into columns and values, or a list into the values for `IN`:

```ts
await sql`INSERT INTO users ${sql({ id, name })}`;                // columns from an object
await sql`UPDATE users SET ${sql({ name })} WHERE id = ${id}`;
await sql`SELECT * FROM users WHERE id IN ${sql(ids)}`;           // a list

const filter = onlyActive ? sql`WHERE active` : sql``;            // parts of a query
await sql`SELECT * FROM users ${filter}`;

const { count } = await sql`DELETE FROM users WHERE id = ${id}`;  // number of changed rows
```

To handle a unique value that is already taken, use `isDuplicate`:

```ts
import { isDuplicate } from "moradon";

try {
  await sql`INSERT INTO users ${sql(user)}`;
} catch (error) {
  if (isDuplicate(error)) throw new HttpError(409, "this email is taken");
  throw error;
}
```

## Transactions

All queries inside `transaction` are saved together. If the function throws, none of them are.

```ts
await database.transaction(async () => {
  await orders.add(order);
  await stock.take(order.items);
});
```

You don't pass a transaction object around. Every query that runs inside the function, also in other functions it calls, belongs to the transaction.

- **Keep transactions short, and don't call other servers in them.** In SQLite only one transaction runs at a time, so others have to wait. In PostgreSQL each one occupies a connection.
- **Nested transactions** work. If the inner one fails and you catch the error, only its own changes are undone.
- **To notify clients, wait until the data is saved.** Otherwise they could load it too early and not find it. Use `afterCommit` inside the transaction:

```ts
await database.transaction(async () => {
  await orders.add(order);
  database.afterCommit(() => channel.publish("new", order)); // skipped if the transaction fails
});
```

## Migrations

A migration is a SQL file that changes the database schema. Its name starts with a number, and migrations run in the order of these numbers. Create an empty one with this command, which uses the current date and time as the number:

```sh
bunx moradon migration add-users
# made migrations/20261227214638_add_users.sql
```

You can also name files yourself, such as `001_users.sql`. Choose one style for a project: a low number like `002` would run before all files that start with a date.

Point the database to the folder:

```ts
new Database(url, { migrations: new URL("./migrations/", import.meta.url) });
```

New migrations run when the app starts. Each runs once, in a transaction. Several processes can start at the same time, since only one of them runs the migrations and the others wait.

Don't edit a migration that has already run. The app refuses to start then, because databases that ran the old version would differ from new ones. Add another migration instead.

## Use an existing connection

If your app already has a PostgreSQL connection, for example for an ORM, pass it to `Database`. [Jobs](jobs.md) and [accounts](accounts.md) can then share it:

```ts
import { SQL } from "bun";
import { Database, Jobs } from "moradon";

const connection = new SQL("postgres://…");
const jobs = new Jobs({ database: new Database(connection) });
```

Moradon only adds tables that start with `moradon_`, and doesn't close the connection. You close it yourself.

A transaction that your ORM starts doesn't include Moradon's queries. To save an order and add a job together, run both inside `database.transaction`.

## Differences between the two

- Your SQL is sent as you write it, so use the syntax of the database you chose.
- PostgreSQL returns `BIGINT` as a string. SQLite returns a `BOOLEAN` as `0` or `1`.
- With SQLite, Moradon turns on foreign key checks and write-ahead logging, so reads don't wait for writes.
- `database.connection` is the underlying [`Bun.SQL`](https://bun.com/docs/api/sql), for features that `sql` doesn't have. With SQLite, use it only for reading, because it is a second connection and its writes could collide with those of `sql`.
