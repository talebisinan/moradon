import { Database } from "moradon";

const database = new Database("sqlite://data/app.db");
const { sql } = database;

export async function placeOrder(id: string, productId: string) {
  await database.transaction(async () => {
    await sql`INSERT INTO orders ${sql({ id, productId })}`;
    await sql`UPDATE products SET stock = stock - 1
              WHERE id = ${productId}`;
  });
}
