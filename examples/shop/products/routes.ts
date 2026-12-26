import { App } from "moradon";
import type { ProductRepository } from "./products.ts";

export const productRoutes = (products: ProductRepository) =>
  new App().get("/", { docs: { summary: "List the products" } }, async (c) => c.json(await products.all()));
