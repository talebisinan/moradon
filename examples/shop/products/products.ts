export interface Product {
  readonly id: string;
  readonly name: string;
  /** In cents. */
  readonly price: number;
  readonly stock: number;
}

export interface ProductRepository {
  all(): Promise<Product[]>;
  find(id: string): Promise<Product | undefined>;
  /** Takes some out of stock. Returns false, and takes nothing, if there aren't enough. */
  take(id: string, quantity: number): Promise<boolean>;
}
