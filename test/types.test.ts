/** Checks of types, which `bun run check` makes. `@ts-expect-error` fails there if the line below is fine. */
import { expectTypeOf, test } from "bun:test";
import { z } from "zod";
import { client, http } from "../src/client.ts";
import { App, Channel, MemorySessions, type Middleware, session } from "../src/index.ts";
import { shop } from "./fixtures/shop.ts";

const api = client<typeof shop>(http("http://localhost", shop.fetch), {
  headers: { authorization: "Bearer ada" },
});

test("an answer's body has the type that its status tells", async () => {
  const answer = await api.get("/orders/:id", { param: { id: "1" } });
  if (answer.status === 200) expectTypeOf(answer.body).toEqualTypeOf<{ id: string; at: string }>();
  if (answer.ok) expectTypeOf(answer.body).toEqualTypeOf<{ id: string; at: string }>();
  if (answer.status === 404) expectTypeOf(answer.body).toEqualTypeOf<{ missing: string }>();
  if (answer.status === 500) expectTypeOf(answer.body).toEqualTypeOf<unknown>();
});

test("a client knows the routes and what they need", () => {
  const wrong = [
    // @ts-expect-error there is no such route
    () => api.get("/nothing"),
    // @ts-expect-error there is no such method for it
    () => api.put("/orders"),
    // @ts-expect-error the parameter is missing
    () => api.get("/orders/:id"),
    // @ts-expect-error the body is missing
    () => api.post("/orders"),
    // @ts-expect-error the body has the wrong type
    () => api.post("/orders", { json: { sku: "a", quantity: "1" } }),
  ];
  expectTypeOf(wrong).toBeArray();
});

test("handlers know their inputs and variables", () => {
  const setUser: Middleware<{ user: { name: string } }> = (_, next) => next();
  const needsUser = new App<{ user: { name: string } }>().get("/", (c) => c.text(c.get("user").name));

  new App()
    // @ts-expect-error nothing has set the user yet
    .get("/early", (c) => c.json(c.get("user")))
    .use((_, next) => next())
    .use(setUser)
    .use((c, next) => {
      expectTypeOf(c.get("user").name).toBeString();
      return next();
    })
    .get("/users/:id/*", (c) => {
      expectTypeOf(c.get("user").name).toBeString();
      c.req.param("*");
      // @ts-expect-error the path has no such parameter
      if (c.req.path === "") c.req.param("name");
      return c.text(c.req.param("id"));
    })
    .route("/ok", needsUser);

  // @ts-expect-error this app doesn't set the user
  new App().route("/bad", new App<{ user: { name: string } }>());
});

test("sockets know their messages at both ends", () => {
  const Order = z.object({ id: z.number() });
  const dates = new Channel<{ at: Date }>("dates");
  const numbers = new Channel<number>("numbers");
  const app = new App().ws("/orders/:id", { receive: Order, send: z.object({ at: z.date() }) }, (c) => {
    expectTypeOf(c.req.param("id")).toBeString();
    return {
      message(socket, order) {
        expectTypeOf(order).toEqualTypeOf<{ id: number }>();
        socket.join(dates, "a");
        // @ts-expect-error the channel carries other messages
        socket.join(numbers, "a");
        // @ts-expect-error the message has the wrong type
        socket.send({ at: 1 });
      },
    };
  });
  const connect = () => {
    const socket = client<typeof app>(http("")).ws("/orders/:id", { param: { id: 1 } });
    socket.on("message", (message) => expectTypeOf(message).toEqualTypeOf<{ at: string }>());
    // @ts-expect-error the message has the wrong type
    socket.send({ id: "1" });
  };
  expectTypeOf(connect).toBeFunction();
});

test("a session has the type of its data", () => {
  new App().use(session<{ user: string }>({ store: new MemorySessions() })).get("/", (c) => {
    expectTypeOf(c.get("session").data).toEqualTypeOf<{ user: string } | undefined>();
    return c.text("");
  });
});
