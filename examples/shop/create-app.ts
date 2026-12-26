/** Puts the features together. Tests call this with a database and a mailer of their own. */
import { App, type Database, Jobs, type Mailer } from "moradon";
import { Orders } from "./orders/orders.ts";
import { receiptJob } from "./orders/receipt.ts";
import { orderRoutes } from "./orders/routes.ts";
import { SqlOrders } from "./orders/sql-orders.ts";
import { productRoutes } from "./products/routes.ts";
import { SqlProducts } from "./products/sql-products.ts";

export interface Parts {
  readonly database: Database;
  readonly mailer: Mailer;
  readonly jobs?: Jobs;
}

export function createApp({ database, mailer, jobs = new Jobs({ database }) }: Parts) {
  const products = new SqlProducts(database);
  const receipt = receiptJob(jobs, mailer);
  const orders = new Orders({
    database,
    products,
    orders: new SqlOrders(database),
    onPlaced: (order) => receipt.add(order),
  });

  return new App()
    .with(database)
    .with(jobs)
    .route("/products", productRoutes(products))
    .route("/orders", orderRoutes(orders))
    .docs("/docs", { title: "Shop" });
}
