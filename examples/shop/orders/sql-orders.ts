import type { Database, Sql } from "moradon";
import type { Order, OrderRepository } from "./orders.ts";

export class SqlOrders implements OrderRepository {
  readonly #sql: Sql;

  constructor({ sql }: Database) {
    this.#sql = sql;
  }

  async add({ id, email, productId, quantity, total }: Order): Promise<void> {
    await this.#sql`INSERT INTO orders ${this.#sql({ id, email, product_id: productId, quantity, total })}`;
  }
}
