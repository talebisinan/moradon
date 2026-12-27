# Chat

One room with a login, a WebSocket and a page in React.

## Run it

From the root of the repository, after `bun install`:

```sh
bun src/cli/main.ts dev examples/chat/main.ts
```

Open http://localhost:3000 in two browsers, and log in with two names.

## How it works

### The page and the server share their types

[`create-app.ts`](create-app.ts) exports `ChatApp`, the type of the app. The [client of the page](page/api.ts) is made from it, so a message with a wrong field is an error in the editor and not in the browser.

### Nobody misses a message

[`room.ts`](room.ts) joins the channel first, and only then sends the last 50 messages. The other way round, a message that comes in between would be lost. This way it may arrive twice.

### Who is allowed in

[`login.ts`](login.ts) keeps the name in a session. `requireLogin` stands before the room in [`create-app.ts`](create-app.ts), so a socket without a login isn't opened.

The login takes only a name, to keep the example short. For passwords and emails, see [Room bookings](../bookings).

## Read more

- [Sockets and live updates](../../docs/live-updates.md)
- [Sessions](../../docs/accounts.md#cookies-and-sessions)
- [Files and pages](../../docs/pages.md)
