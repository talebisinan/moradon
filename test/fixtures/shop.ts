/** An app that uses most of the framework, for the tests to run over each connection. */
import { z } from "zod";
import { App, type Middleware } from "../../src/index.ts";

export class OutOfStock extends Error {
  constructor(readonly sku: string) {
    super(`${sku} is out of stock`);
  }
}

const NewOrder = z.object({ sku: z.string().min(1), quantity: z.number().int().positive() });
const Paging = z.object({ limit: z.coerce.number<number | string>().max(100).default(10) });

const authenticate: Middleware<{ user: string }> = (c, next) => {
  const token = c.req.header("authorization");
  if (!token) return c.json({ error: "who are you?" }, 401);
  c.set("user", token.replace("Bearer ", ""));
  return next();
};

const orders = new App<{ user: string }>()
  .get("/", { query: Paging }, (c) => c.json({ user: c.get("user"), limit: c.req.valid("query").limit }))
  .get("/:id", (c) => {
    const id = c.req.param("id");
    if (id === "missing") return c.json({ missing: id }, 404);
    return c.json({ id, at: new Date(0) });
  })
  .post("/", { json: NewOrder }, async (c) => {
    const order = c.req.valid("json");
    if (order.sku === "sold-out") throw new OutOfStock(order.sku);
    await Bun.sleep(1);
    return c.json({ ...order, by: c.get("user") }, 201);
  })
  .delete("/:id", (c) => c.body(null, 204));

export const shop = new App()
  .use(async (_, next) => {
    const reply = await next();
    reply.headers.set("x-served-by", "shop");
    return reply;
  })
  .onError((error, c) => {
    if (error instanceof OutOfStock) return c.json({ error: error.message }, 409);
  })
  .get("/", (c) => c.text("hello"))
  .get("/bytes", (c) => c.body(new Uint8Array([1, 2, 255])))
  .get("/stream", (c) => c.html(new Blob(["<p>", "ünï", "</p>"]).stream()))
  .get("/file", (c) => c.body(Bun.file(import.meta.path)))
  .get("/crash", (): never => {
    throw new Error("a secret");
  })
  .get("/huge", (c) => c.text("x".repeat(2 ** 21)))
  .post("/form", async (c) => c.json(String((await c.req.formData()).get("name"))))
  .get("/files/*", (c) => c.text(c.req.param("*")))
  .use(authenticate)
  .route("/orders", orders);
