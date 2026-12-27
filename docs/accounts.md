# Accounts

Accounts gives your app sign-up, login, password reset and email changes, for users with an email address and password. It includes the routes, the emails and the database tables.

It doesn't support logging in with Google or similar services, or two-factor authentication.

## Add it to your app

```ts
// create-app.ts
import { Accounts, App, type Database, type Mailer } from "moradon";

export function createApp(database: Database, mailer: Mailer) {
  const accounts = new Accounts({ database, mailer, origin: "http://localhost:3000" });
  return new App()
    .with(database)
    .route("/api/account", accounts.routes)
    .use(accounts.required)
    .get("/api/hello", (c) => c.text(`Hello ${c.get("user").email}`));
}
```

1. `accounts.routes` adds the routes for signing up, logging in and so on.
2. `accounts.required` is [middleware](middleware.md). Routes after it answer `401` if nobody is logged in.
3. `c.get("user")` is the logged-in user: `{ id, email, createdAt }`.

For routes that also work without a login, use `accounts.optional`. `c.get("user")` can then be `undefined`.

To start a new project with accounts, run `moradon new my-app --accounts`. To add them to one made with `moradon new`, run [`moradon add accounts`](cli.md#moradon-add-accounts).

## How sign-up works

1. The user enters an email address. Your page sends it to `POST /sign-up`.
2. Moradon emails them a link to your page: `https://example.com/set-password#<token>`.
3. On that page the user chooses a password. The page sends the token and the password to `POST /set-password`.
4. The account is created and the user is logged in.

The account is only created in step 4, so every account has a confirmed email address. Password reset works the same way, starting with `POST /forgot-password`.

You build the pages, or use the React ones from `moradon new my-app --accounts --page react`. To use other paths than `/set-password` and `/confirm-email`, set `pages`.

## Routes

These are relative to where you mount them, `/api/account` above. Inputs are JSON.

| Route | Input | What it does |
| --- | --- | --- |
| `POST /sign-up` | `email` | Emails a link to choose a password |
| `POST /forgot-password` | `email` | Emails a link to choose a new password |
| `POST /set-password` | `token`, `newPassword` | Saves the password and logs in |
| `POST /login` | `email`, `password` | Logs in |
| `POST /logout` | | Logs out |
| `GET /` | | Returns the logged-in user |
| `POST /password` | `password`, `newPassword` | Changes the password and logs out other devices |
| `POST /email` | `email`, `password` | Emails a confirmation link to the new address |
| `POST /confirm-email` | `token` | Changes the email address |
| `GET /devices` | | Lists where the user is logged in |
| `DELETE /devices/:id` | | Logs out one device |
| `POST /sign-out-others` | | Logs out all other devices |

## Test it

`Outbox` collects emails instead of sending them:

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { Database } from "moradon";
import { Outbox, visitor } from "moradon/testing";
import { createApp } from "./create-app.ts";

test("a user can sign up", async () => {
  await using database = new Database("sqlite://:memory:");
  const outbox = new Outbox();
  const ada = visitor(createApp(database, outbox));
  expect((await ada.get("/api/hello")).status).toBe(401);

  await ada.post("/api/account/sign-up", { json: { email: "ada@example.com" } });
  await Bun.sleep(50); // without `jobs`, the email is sent after the response, so wait for it
  const token = outbox.linkTo("ada@example.com").hash.slice(1);
  await ada.post("/api/account/set-password", { json: { token, newPassword: "a long enough password" } });

  expect((await ada.get("/api/hello")).body).toBe("Hello ada@example.com");
});
```

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `database` | required | Where accounts are stored |
| `mailer` | required | Sends the emails, see [Email](email.md) |
| `origin` | required | The address of your site. Links in emails start with it |
| `jobs` | none | Sends emails as [jobs](jobs.md), so that failed ones are retried. Recommended, because without it a failed email is only logged |
| `appName` | host of `origin` | The name used in emails |
| `pages` | `/set-password`, `/confirm-email` | The pages that links open: `{ setPassword, confirmEmail }` |
| `emails` | English texts | Replaces the text of some or all emails |
| `minPasswordLength` | `15` | [NIST recommends 15](https://pages.nist.gov/800-63-4/sp800-63b.html) when there is no second factor |
| `checkPassword` | none | A function `(password, email)` that can reject a new password, such as a leaked one, by returning the reason as text |
| `onSignUp` | none | Runs for each new account, in the same transaction |
| `cacheSeconds` | `0` | Keeps logins in memory, see [below](#save-a-query-per-request) |

## Manage accounts in code

```ts
await accounts.create("admin@example.com", password); // without an email, e.g. for the first admin
await accounts.list();                                 // all accounts, oldest first
await accounts.setPassword(id, newPassword);           // also logs the user out everywhere
await accounts.delete(id);
```

Before something that can't be undone, ask for the password again. The method `checkPassword` throws an error if it isn't the user's password:

```ts
await accounts.checkPassword(c, json.password);
```

To link your own tables to a user, reference `moradon_accounts (id)`:

```sql
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES moradon_accounts (id) ON DELETE CASCADE,
  text TEXT NOT NULL
);
```

## Security

- **Passwords** are hashed with Argon2id, which is slow on purpose, so that a stolen database is hard to crack. Tokens in links and cookies are stored as hashes too.
- **Guessing is limited** to 10 passwords per account in 15 minutes and 100 per hour. A locked-out user can still reset the password by email.
- **Emails are limited** to 5 per hour for each address.
- **Responses never say whether an address has an account**, so nobody can use your login form to find out who is registered.
- **Links work once**, for one hour, or one day for sign-up.
- **A new password** logs out all other devices and cancels open links.
- **A login ends** after 30 days without use. Its open WebSockets and event streams close within about 5 seconds, because open connections are checked every 5 seconds.

## Save a query per request

By default every request looks up the login in the database, so a logout takes effect immediately everywhere. If that query is too slow, for example with PostgreSQL on another machine, keep logins in memory for a few seconds:

```ts
new Accounts({ database, mailer, origin, cacheSeconds: 5 });
```

The trade-off is that a logout can take effect later on other machines. The process that handles a logout tells the others and waits for them before it answers, so a request sent after the reply is refused by every process of the same `serve`. The exception is a process that doesn't respond within a second, because a logout shouldn't wait for one that hangs. Processes on other machines aren't told, so there a logout can take the full 5 seconds. To tell them too, add a [`PostgresBus`](clustering.md#several-machines), which sends messages between machines through PostgreSQL. All messages then go through PostgreSQL, also between processes on the same machine, and the reply to a logout doesn't wait for them. So every other process learns of it a moment after the reply.
