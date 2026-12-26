/** The rules for orders. Nothing here knows about requests, SQL or email. */
import type { Database } from "moradon";
import type { ProductRepository } from "../products/products.ts";

export interface NewOrder {
  readonly email: string;
  readonly productId: string;
  readonly quantity: number;
}

export interface Order extends NewOrder {
  readonly id: string;
  /** In cents. */
  readonly total: number;
}

export interface OrderRepository {
  add(order: Order): Promise<void>;
}

export class UnknownProduct extends Error {
  constructor(id: string) {
    super(`there is no product ${id}`);
  }
}

export class OutOfStock extends Error {
  constructor(name: string) {
    super(`there isn't enough of ${name} left`);
  }
}

export interface OrdersOptions {
  readonly database: Pick<Database, "transaction">;
  readonly products: ProductRepository;
  readonly orders: OrderRepository;
  /** Runs in the same transaction as the order. */
  readonly onPlaced: (order: Order) => Promise<unknown>;
}

export class Orders {
  readonly #options: OrdersOptions;

  constructor(options: OrdersOptions) {
    this.#options = options;
  }

  /** The stock, the order and what follows from it are saved together, or not at all. */
  place({ email, productId, quantity }: NewOrder): Promise<Order> {
    const { database, products, orders, onPlaced } = this.#options;
    return database.transaction(async () => {
      const product = await products.find(productId);
      if (!product) throw new UnknownProduct(productId);
      if (!(await products.take(productId, quantity))) throw new OutOfStock(product.name);

      const order = { id: crypto.randomUUID(), email, productId, quantity, total: product.price * quantity };
      await orders.add(order);
      await onPlaced(order);
      return order;
    });
  }
}
