import { App } from "moradon";
import { z } from "zod";
import { type Orders, OutOfStock, UnknownProduct } from "./orders.ts";

const NewOrder = z.object({
  email: z.email(),
  productId: z.string(),
  quantity: z.number().int().min(1).max(100),
});

export const orderRoutes = (orders: Orders) =>
  new App()
    .onError((error, c) => {
      if (error instanceof UnknownProduct) return c.json({ error: error.message }, 404);
      if (error instanceof OutOfStock) return c.json({ error: error.message }, 409);
    })
    .post("/", { json: NewOrder, docs: { summary: "Place an order" } }, async (c) =>
      c.json(await orders.place(c.req.valid("json")), 201),
    );
