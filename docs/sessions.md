# Sessions

A session stores data about a visitor on the server. The visitor's browser only gets a cookie with a random ID.

For users with an email address and password, use [Accounts](accounts.md). It has its own sessions, with their own cookie and lifetime, so you don't need this page.

```ts
// create-app.ts
import { App, type Database, HttpError, SqlSessions, session } from "moradon";
import { z } from "zod";

const Login = z.object({ name: z.string().min(1) });

export function createApp(database: Database) {
  return new App()
    .with(database)
    .use(session<{ name: string }>({ store: new SqlSessions(database) }))
    .post("/login", { json: Login }, (c, { json }) => {
      c.get("session").start({ name: json.name });
      return c.body(null, 204);
    })
    .post("/logout", (c) => {
      c.get("session").end();
      return c.body(null, 204);
    })
    .get("/me", (c) => {
      const { data } = c.get("session");
      if (!data) throw new HttpError(401, "please log in");
      return c.json(data);
    });
}
```

## Require a login

To protect many routes, check the session once with [`provide`](middleware.md#the-three-helpers). It sets `user` for the routes after it, or rejects the request:

```ts
app
  .use(session<{ name: string }>({ store }))
  .use(
    provide("user", (c) => {
      const { data } = c.get("session");
      if (!data) throw new HttpError(401, "please log in");
      return data;
    }),
  )
  .get("/hello", (c) => c.text(`Hello ${c.get("user").name}`));
```

### In a separate file

Inside `use`, TypeScript knows from the chain that there is a session. In another file it can't, so name the variables that the code reads:

```ts
// require-user.ts
import { App, type Context, HttpError, provide, type Session } from "moradon";

interface User {
  name: string;
}

export const requireUser = provide("user", (c: Context<{ session: Session<User> }>) => {
  const { data } = c.get("session");
  if (!data) throw new HttpError(401, "please log in");
  return data;
});

// an app that is mounted after requireUser
export const notes = new App<{ user: User }>()
  .get("/", (c) => c.text(`Notes of ${c.get("user").name}`));
```

```ts
app
  .use(session<User>({ store }))
  .use(requireUser)
  .route("/notes", notes);
```

If you forget the session or `requireUser`, that is a type error.

## Use a session

| Call | What it does |
| --- | --- |
| `c.get("session").data` | The stored data, or `undefined` without a session |
| `.start(data)` | Starts a session. It always gets a new ID, so an attacker can't make a victim use an ID that the attacker knows |
| `.update(data)` | Replaces the data |
| `.end()` | Deletes the session and its cookie |

Changes are saved after the handler returns. If two requests change the same session at the same time, the later one wins.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `store` | required | Where sessions are kept |
| `maxAge` | 2 weeks | Seconds until an unused session ends |
| `secure` | `true` | Sends the cookie only over HTTPS or to localhost. Safari needs `false` on localhost |

The cookie is called `__Host-session`, or `session` with `secure: false`.

## Stores

- **`new SqlSessions(database)`** saves sessions in SQLite or PostgreSQL. It creates the table `moradon_sessions`. IDs are stored as hashes, so a leaked database can't be used to log in.
- **`new MemorySessions()`** keeps them in memory, for tests. They are lost on restart, and it can't be used with [several processes](clustering.md), because each would have its own sessions.
- **Your own**, such as Redis: implement the `SessionStore` interface.

## Save a query per request

By default every request reads the session from the database. To keep it in memory for a few seconds:

```ts
new SqlSessions(database, { cacheSeconds: 5 });
```

The trade-off is that a logout takes effect later in the other processes of your app. The process that handles the logout tells the others, which takes a moment, and a request in between can still succeed. Processes on other machines aren't told, so there it can take the full 5 seconds. To tell them too, add a [`PostgresBus`](clustering.md#several-machines), which sends messages between machines through PostgreSQL.

## Signed cookies

`SignedCookie` stores a value in the cookie itself. The user can read it, but if they change it, `get` returns `undefined`.

```ts
import { SignedCookie } from "moradon";

const cart = new SignedCookie("cart", { secret: COOKIE_SECRET, maxAge: 86_400 });

app
  .post("/cart/:id", (c) => {
    cart.set(c, c.req.param("id"));
    return c.body(null, 204);
  })
  .get("/cart", (c) => c.json({ id: cart.get(c) ?? null }));
```

The secret needs at least 32 characters. To replace it without invalidating existing cookies, pass a list: `secret: [newSecret, oldSecret]`. New cookies use the first one.
