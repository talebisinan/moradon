# Typed client

The client calls your API with full type checking. It gets the paths, inputs and responses from the type of your app, so there is no code generation.

```ts
// app.ts
import { App } from "moradon";
import { z } from "zod";

const app = new App()
  .get("/users/:id", (c) => c.json({ id: c.req.param("id"), name: "Ada" }))
  .post("/users", { json: z.object({ name: z.string() }) }, (c, { json }) => c.json(json, 201));

export default app;
```

```ts
// client.ts
import { client, http } from "moradon/client";
import type app from "./app.ts";

const api = client<typeof app>(http("http://localhost:3000"));

const response = await api.get("/users/:id", { param: { id: 1 } });
if (response.ok) console.log(response.body.name); // body is { id: string; name: string }
```

Use `import type`. It is removed when the code is compiled, so none of your server code ends up in the browser.

## Send input

The path is written as in the app, and values go in the second argument:

```ts
await api.get("/users/:id", { param: { id: 1 } });
await api.get("/users", { query: { page: 2 } });
await api.post("/users", { json: { name: "Ada" } });
await api.post("/users", { json: { name: "Ada" }, headers: { authorization: token } });
```

A wrong path, a missing field or a wrong type is a type error. Path parameters can be strings or numbers, since both become part of the URL.

## Read the response

| Property | What it is |
| --- | --- |
| `ok` | `true` for status codes 200 to 299 |
| `status` | The status code |
| `body` | The body: parsed JSON, a string for text, bytes for other types, `null` if empty |
| `headers` | The response headers |

Error responses don't throw. Check `ok` or `status` first, and TypeScript then knows the type of `body`. For a status that your handler doesn't return itself, such as a `500`, `body` is `unknown`.

## Options

```ts
const api = client<typeof app>(http("https://api.example.com"), {
  headers: () => ({ authorization: `Bearer ${getToken()}` }), // called for each request
  timeoutMs: 5_000,
});
```

If there is no answer in time, the call throws a `CallTimeoutError`. The limit is 30 seconds unless you set `timeoutMs`.

## Choose a connection

| Connection | Use it for |
| --- | --- |
| `http("https://api.example.com")` | Browsers and other servers |
| `http("http://localhost", app.fetch)` | Calling an app in the same process, without a server |
| `shm("/run/app/users.sock")` | Another service on the same Linux machine, see [Shared memory](shared-memory.md) |

`app.fetch` is the function that answers a request. Passing it to `http` skips the network.

The calls are the same for each, so you can change the connection later without changing the rest of your code.

## WebSockets

`api.ws` opens a typed [WebSocket](websockets.md):

```ts
using socket = api.ws("/rooms/:room", { param: { room: "tea" } });

socket.on("message", ({ from, text }) => console.log(from, text));
socket.send({ text: "hello" });
```

It reconnects when the connection breaks. The server then sees a new socket and doesn't resend what was missed, so load the current state in `socket.on("open", …)`. `using` closes the socket at the end of the block, and `socket.close()` does it by hand.
