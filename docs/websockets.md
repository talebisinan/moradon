# WebSockets and live updates

Use a **WebSocket** when both sides send messages, such as in a chat. Use **server-sent events** when only the server does, such as for a live dashboard. A **channel** delivers a message to many clients of either kind.

## WebSockets

```ts
// app.ts
import { App, Channel } from "moradon";
import { z } from "zod";

const Message = z.object({ text: z.string().max(500) });
const rooms = new Channel<{ text: string }>("rooms");

export default new App().ws("/rooms/:room", { receive: Message, send: Message }, (c) => {
  const room = c.req.param("room");
  return {
    open: (socket) => socket.join(rooms, room),
    message: (socket, message) => rooms.publish(room, message),
  };
});
```

Everyone connected to `/rooms/tea` gets every message sent to that room:

1. The function runs for each client that connects, after your [middleware](middleware.md). It returns what to do for each event.
2. `socket.join(rooms, room)` subscribes the client to a topic of the channel.
3. `rooms.publish(room, message)` sends the message to everyone in that topic.

Messages are JSON. `receive` is a schema that checks each incoming message, and an invalid one closes the socket. `send` only sets the type for the [typed client](typed-client.md#websockets) and isn't checked.

### Events

| Event | When it runs |
| --- | --- |
| `open(socket)` | The client connected |
| `message(socket, message)` | A JSON message arrived |
| `binary(socket, bytes)` | A binary message arrived |
| `close(socket, code, reason)` | The connection ended |
| `error(socket, error)` | One of the others threw an error. Without it, the socket closes and the error is logged |

### Socket methods

| Method | What it does |
| --- | --- |
| `socket.send(message)` | Sends to this client only |
| `socket.sendBytes(bytes)` | Sends binary data |
| `socket.join(channel, topic)` | Subscribes to a topic |
| `socket.leave(channel, topic)` | Unsubscribes. This happens automatically on close |
| `socket.close(code?, reason?)` | Closes the connection |

### Connections from other sites

By default, only pages of your own site can connect. Browsers send your users' cookies with every connection, so any other site could otherwise act as your user. Allow specific sites with `origins`:

```ts
app.ws("/live", { origins: ["https://app.example.com"] }, setUp);
```

## Server-sent events

Return `c.events` with a channel, and every published message is sent to the client:

```ts
const orders = new Channel<Order>("orders");

app
  .get("/orders/live", (c) => c.events(orders.listen("new")))
  .post("/orders", { json: NewOrder }, async (c, { json }) => {
    const order = await service.add(json);
    orders.publish("new", order);
    return c.json(order, 201);
  });
```

In the browser, `EventSource` receives them and reconnects automatically:

```ts
const source = new EventSource("/orders/live");
source.onmessage = ({ data }) => show(JSON.parse(data));
```

## Channels

A channel delivers messages by topic. A topic is any text that you choose, such as the name of a room, and only its subscribers get the message. Create the channel once, at the top of a file, and publish from anywhere in your app:

```ts
const prices = new Channel<Price>("prices");

prices.publish("gold", price);
const stop = prices.subscribe("gold", (price) => console.log(price)); // call stop() to end it
```

| Method | What it does |
| --- | --- |
| `publish(topic, message)` | Sends to all subscribers. Add `{ except: socket }` to skip the sender |
| `subscribe(topic, fn)` | Calls a function for each message |
| `listen(topic)` | Returns an async iterator, for `c.events` or `for await` |

**Several processes:** a channel reaches every client on the machine, whichever [worker process](clustering.md) of your app the client is connected to. For several machines, add a [`PostgresBus`](clustering.md#several-machines).

**Channels don't store messages.** A client only gets what is published while it's connected.

## Reconnecting without gaps

Connections break, and messages sent in the meantime are gone. Load the current state each time a connection opens, and then apply the live messages. Subscribe first and load second. The other way round, you would miss a message sent in between.

Here `history` stands for your own code that reads the last messages from the database, since a channel doesn't store them:

```ts
open: async (socket) => {
  socket.join(rooms, room);
  for (const message of await history.last(room, 50)) socket.send(message);
},
```

A message can then arrive twice, so give messages an ID if that matters.

Moradon closes a connection when messages were or may have been lost, for example because the client is too slow. The client reconnects and loads the state again, instead of silently showing old data. For your own `subscribe` calls, pass `{ onMissed: () => reload() }`.

## Test a WebSocket

WebSockets need a running server. Port `0` picks a free one:

```ts
// app.test.ts
import { expect, test } from "bun:test";
import { serve } from "moradon";
import { client, http } from "moradon/client";
import app from "./app.ts";

test("sends messages to the room", async () => {
  await using server = await serve(app, { port: 0 });
  const api = client<typeof app>(http(server.url.origin));
  using socket = api.ws("/rooms/:room", { param: { room: "tea" } });

  const received = new Promise((resolve) => socket.on("message", resolve));
  socket.on("open", () => socket.send({ text: "hello" }));
  expect(await received).toEqual({ text: "hello" });
});
```
