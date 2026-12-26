import type { Database, Sql } from "moradon";
import type { Product, ProductRepository } from "./products.ts";

export class SqlProducts implements ProductRepository {
  readonly #sql: Sql;

  constructor({ sql }: Database) {
    this.#sql = sql;
  }

  async all(): Promise<Product[]> {
    return this.#sql<Product>`SELECT * FROM products ORDER BY name`;
  }

  async find(id: string): Promise<Product | undefined> {
    const [product] = await this.#sql<Product>`SELECT * FROM products WHERE id = ${id}`;
    return product;
  }

  async take(id: string, quantity: number): Promise<boolean> {
    const { count } = await this.#sql`
      UPDATE products SET stock = stock - ${quantity} WHERE id = ${id} AND stock >= ${quantity}`;
    return count > 0;
  }
}
