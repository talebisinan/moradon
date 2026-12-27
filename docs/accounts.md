# Sessions, accounts and email

## Example: a page only for those who are logged in

Sign up through the link in the email, then ask for something private. The test keeps the emails instead of sending them. To run it, [install Moradon and Zod](getting-started.md#install) in a folder and add these files:

```ts
// app.ts
import { Accounts, App, type Database, type Mailer } from "moradon";

export function createApp(database: Database, mailer: Mailer) {
  const accounts = new Accounts({ database, mailer, origin: "http://localhost:3000" });
  return new App()
    .with(database)
    .with(accounts)
    .route("/api/account", accounts.routes)
    .use(accounts.required)
    .get("/api/hello", (c) => c.json(`hello ${c.get("user").email}`));
}
```

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { Database } from "moradon";
import { Outbox, visitor } from "moradon/testing";
import { createApp } from "./app.ts";

test("only those who are logged in are greeted", async () => {
  const database = new Database("sqlite://:memory:");
  const outbox = new Outbox();
  const ada = visitor(createApp(database, outbox));
  expect((await ada.get("/api/hello")).status).toBe(401);

  await ada.post("/api/account/sign-up", { json: { email: "ada@example.com" } });
  await Bun.sleep(50); // without jobs, the email is sent beside the request
  const token = outbox.linkTo("ada@example.com").hash.slice(1);
  await ada.post("/api/account/set-password", { json: { token, newPassword: "a long enough password" } });

  expect((await ada.get("/api/hello")).body).toBe("hello ada@example.com");
  await database.stop();
});
```

`bun test` runs it.

## Cookies and sessions

`c.req.cookie`, `c.setCookie` and `c.deleteCookie` handle cookies. By default scripts can't read them, other sites can't use them, and they need HTTPS or localhost. `SignedCookie` is for values that a visitor may read but not change.

A session remembers a visitor on the server:

```ts
const store = new SqlSessions(database);

app
  .use(session<{ userId: number }>({ store }))
  .post("/login", { json: Login }, async (c) => {
    const user = await users.verify(c.req.valid("json"));
    c.get("session").start({ userId: user.id });
    return c.body(null, 204);
  })
  .get("/me", (c) => c.json(c.get("session").data ?? null));
```

- `start`, `update` and `end` are kept once the reply is made. `start` always makes a new id, so an id that someone planted before the login is worth nothing.
- The store has only a hash of the id. `MemorySessions` is for tests, and anything that implements `SessionStore` can be a store.
- `new SqlSessions(database, { cacheSeconds: 5 })` has each process remember sessions instead of asking the database for each request. [What that means for a logout](#remembering-logins) is the same as for accounts.
- A session ends after two weeks without use, or after `maxAge` seconds.
- **Safari** doesn't take these cookies from `http://localhost`. Use `secure: false` there while you develop.
- For people who log in with a password, use `Accounts` instead, which has sessions of its own.

## Accounts

`new my-app --accounts` starts with them. **To add them to a project that you have already**, run this in its folder:

```sh
bun run moradon add accounts
```

It adds the settings, the forms if the project has a page from `--page`, and makes small changes where the app is put together. It only changes code that looks as it expects, and otherwise says what to do by hand, so what you wrote stays. The data stays too. Nothing needs a login after that until you say so.

People sign up with an email address and a password:

```ts
const mailer = createMailer({ url: SMTP_URL, from: "Notes <hello@example.com>" });
const jobs = new Jobs({ database });
const accounts = new Accounts({ database, jobs, mailer, origin: "https://notes.example.com" });

new App()
  .with(database)
  .with(jobs) // sends the emails, see "Background jobs"
  .route("/api/account", accounts.routes)
  .use(accounts.required) // 401 for those who aren't logged in
  .get("/api/hello", (c) => c.json(`hello ${c.get("user").email}`));
```

`accounts.optional` lets everyone pass, and `c.get("user")` may then be nothing. These are the routes:

| Route                                    | Takes                     | What it does                                                 |
| ---------------------------------------- | ------------------------- | ------------------------------------------------------------ |
| `POST /sign-up`, `POST /forgot-password` | `email`                   | Sends a link to choose a password                            |
| `POST /set-password`                     | `token`, `newPassword`    | Makes the account or changes its password, and logs in       |
| `POST /login`, `POST /logout`            | `email`, `password`       | Logging out takes nothing                                    |
| `GET /`                                  |                           | Gives the user                                               |
| `POST /password`                         | `password`, `newPassword` | Changes the password, and signs out the other devices        |
| `POST /email`                            | `email`, `password`       | Sends a link to the new address, which changes nothing yet   |
| `POST /confirm-email`                    | `token`                   | Changes the address                                          |
| `GET /devices`, `DELETE /devices/:id`    |                           | Lists where the user is logged in, and signs one of them out |
| `POST /sign-out-others`                  |                           | Leaves only this device                                      |

Links in emails open your pages `/set-password#token` and `/confirm-email#token`, or others with `pages`. `moradon new my-app --accounts --page react` has these pages in React. Without a page, `origin` is the address of the app or site that answers these links. It sends the token to `POST /set-password` or `POST /confirm-email`.

**What it takes care of:**

- An account exists only once someone has opened a link that went to the address. No answer tells whether an address has an account, and the time that it takes doesn't either.
- Passwords are hashed with Argon2id, and need 15 characters, as [NIST](https://pages.nist.gov/800-63-4/sp800-63b.html) asks for where there is no second factor. `minPasswordLength` changes that, and `checkPassword` can refuse more, such as leaked ones.
- Someone can try 10 passwords for an account in 15 minutes, and 100 an hour from all places together. Whoever is locked out by that can still choose a new password with a link. An address gets 5 emails an hour at most.
- Links work once, for an hour, or a day to sign up. A new password ends all other logins and links.
- The database only has hashes of what is in links and cookies.
- A login lasts for 30 days without use. When it ends, open sockets and events of that device are closed within about 5 seconds, in all processes.

**Your own data** can refer to `moradon_accounts (id)`, a text. With `ON DELETE CASCADE` it goes when you call `accounts.delete(id)`. `onSignUp` runs for each new account in the same transaction. `accounts.create(email, password)` makes one without an email, such as the first admin. For a page where an admin sees to the accounts, `accounts.list()` gives them all, the oldest first, with how many places each is logged in at, and `accounts.setPassword(id, password)` gives one another password and ends its logins. `await accounts.checkPassword(c, password)` has a user confirm something that can't be undone.

There is no second factor, and no login by Google or others.

### Remembering logins

Each request with `accounts.required` looks for the login in the database. If that is what slows your app down, such as with PostgreSQL on another machine, `new Accounts({ …, cacheSeconds: 5 })` has each process remember logins for that long.

- **A logout or a new password still counts in all processes, but a moment later.** They tell each other through a channel, so a request that arrives right after a logout may get through once more.
- **On several machines**, pass `bus` too, such as a [`PostgresBus`](processes.md#several-machines). Without it, other machines only notice when the time is over.
- What you change in the tables by hand is noticed when the time is over.

It's off by default, because then a login ends at once for every request.

## Email

`createMailer({ url, from })` gives something with `send({ to, subject, text, html })`. The URL is that of a server for email, such as `smtps://user:password@smtp.example.com`, and you need the package: `bun add nodemailer`. Without a URL it prints emails while you develop, and fails in production. Anything else with a `send` can be a mailer, such as the API of a provider, or a list in a test.

Send emails in a [job](jobs.md), so that nobody waits for it, and one that fails is sent again:

```ts
const sendEmail = jobs.define("send-email", (mail: Mail) => mailer.send(mail));
await sendEmail.add({ to: user.email, subject: "Your order", text });
```

Accounts do that by themselves if they get `jobs`. If the server says that there is no such address, a job isn't tried again.
