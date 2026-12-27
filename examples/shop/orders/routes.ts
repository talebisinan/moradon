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
    .onError(UnknownProduct, 404)
    .onError(OutOfStock, 409)
    .post("/", { json: NewOrder, docs: { summary: "Place an order" } }, async (c, { json }) =>
      c.json(await orders.place(json), 201),
    );
