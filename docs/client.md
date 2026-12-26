# Typed client

## Example: calling an app with types

This calls the app directly, without a server. To run it, [install Moradon](getting-started.md#install) in a folder and add these files:

```ts
// app.ts
import { App } from "moradon";

export default new App().get("/users/:id", (c) => c.json({ id: c.req.param("id") }));
```

```ts
// call.ts
import { client, http } from "moradon/client";
import app from "./app.ts";

// With a server elsewhere: import type the app, and use http("https://…") alone.
const api = client<typeof app>(http("http://localhost", app.fetch));
const answer = await api.get("/users/:id", { param: { id: 1 } });
if (answer.ok) console.log(answer.body.id);
```

```sh
bun call.ts   # prints 1
```

## Connections and calls

The client gets the routes, inputs and replies from the app's type. Import that with `import type`, so none of the server's code comes along.

```ts
import { client, http } from "moradon/client";
import { shm } from "moradon/shm";

const api = client<typeof app>(shm("/run/app/users.sock"));
const answer = await api.get("/users/:id", { param: { id: 1 } });
if (answer.ok) answer.body.id; // string
```

| Connection                            | Reaches the app                             |
| ------------------------------------- | ------------------------------------------- |
| `shm(path)`                           | Over [shared memory](shared-memory.md), on the same machine |
| `http(origin)`                        | Over HTTP, from anywhere                    |
| `http("http://localhost", app.fetch)` | By a direct call, with no server            |

The calls are the same for all three, though only HTTP has sockets and events. So a part of an app can start with direct calls, and move to a service of its own later.

- `ok` and `status` narrow the type of `body`. A status that the handler doesn't give by itself, such as a 500, has a `body` of `unknown`.
- `shm(path, { connections: 4 })` uses up to that many processes of the service. One connection always stays with one process.
- `shm` connects again after a service restarts, and a reload loses no requests. Calls that were under way when a process died fail and aren't repeated, since the service may have acted on them.
- A call fails with a `CallTimeoutError` after 30 seconds. `timeoutMs` changes that, for the client or for one call.

`ws` opens a socket. It connects again when the connection breaks, and `open` then happens again on the server:

```ts
using socket = api.ws("/rooms/:room", { param: { room: "tea" } });
socket.on("message", ({ from, text }) => show(from, text)); // or: for await (const message of socket)
socket.send({ text: "hello" });
```
