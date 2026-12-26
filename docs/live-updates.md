# Sockets and live updates

## Example: a chat room

Whatever one client sends reaches everyone in the room. To run it, [install Moradon and Zod](getting-started.md#install) in a folder and add these files:

```ts
// app.ts
import { App, Channel } from "moradon";
import { z } from "zod";

const Message = z.object({ text: z.string().max(500) });
const rooms = new Channel<z.infer<typeof Message>>("rooms");

export default new App().ws("/rooms/:room", { receive: Message, send: Message }, (c) => {
  const room = c.req.param("room");
  return {
    open: (socket) => socket.join(rooms, room),
    message: (_, message) => rooms.publish(room, message),
  };
});
```

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { serve } from "moradon";
import { client, http } from "moradon/client";
import app from "./app.ts";

test("a message comes back from the room", async () => {
  await using server = await serve(app, { port: 0 });
  const api = client<typeof app>(http(server.url.origin));
  using socket = api.ws("/rooms/:room", { param: { room: "tea" } });
  const answer = new Promise((resolve) => socket.on("message", resolve));
  socket.on("open", () => socket.send({ text: "hello" }));
  expect(await answer).toEqual({ text: "hello" });
});
```

`bun test` runs it.

## Sockets and channels

`ws` adds a route for WebSockets. Its function runs for each client that connects, after the middleware, so it knows the path's parameters and the user. Messages are JSON.

```ts
const ToServer = z.object({ text: z.string().max(500) });
const ToClient = z.object({ from: z.string(), text: z.string() });
const rooms = new Channel<z.infer<typeof ToClient>>("rooms");

app.ws("/rooms/:room", { receive: ToServer, send: ToClient }, (c) => {
  const room = c.req.param("room");
  return {
    open: (socket) => socket.join(rooms, room),
    message: (_, { text }) => rooms.publish(room, { from: c.get("user").name, text }),
  };
});
```

- **A `Channel` carries messages by topic**, to sockets that join it and to anyone who calls `subscribe` or `listen`. Publish from anywhere, such as when something happens in the domain. It reaches all processes that serve the app, where a channel with the same name gets it. Messages have to be JSON.
- `receive` checks each message, and an invalid one closes the socket. `send` only gives a type and checks nothing. Without schemas, messages are `unknown`.
- `open`, `message`, `binary`, `close` and `error` are the events. An unexpected error closes that socket and reveals nothing.
- **Pages of other sites can't connect**, since browsers would send your users' cookies along. List the ones that may in `origins`.
- **Nobody misses messages without a word.** A client that doesn't keep up is closed. If messages between processes were lost, sockets close with the code 1012 and event streams end, so that clients connect again and load what they need. `subscribe` has `onMissed` for that.

If only the server has something to say, `c.events` does that over plain HTTP. In a browser, `EventSource` reads it.

```ts
app.get("/orders/live", (c) => c.events(orders.listen("new")));
```
