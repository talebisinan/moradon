# Shop

Products, orders and a receipt by email. It shows a folder for each feature, and an order that is saved completely or not at all.

## Run it

From the root of the repository, after `bun install`:

```sh
bun src/cli/main.ts dev examples/shop/main.ts
```

http://localhost:3000/docs lists all routes and lets you try them. Or order from another terminal:

```sh
curl -H "content-type: application/json" \
  -d '{"email":"ada@example.com","productId":"teapot","quantity":2}' \
  http://localhost:3000/orders
```

The receipt is printed where the app runs. There are three teapots, so the same order again is refused with a 409.

## How it works

### An order counts as a whole

`place` in [`orders.ts`](orders/orders.ts) takes from the stock, saves the order and adds the job for the receipt, all in one transaction. If one of them fails, none of it happened.

The repositories don't get the transaction passed to them. Every statement that runs inside `database.transaction` is part of it.

### Nobody buys what isn't there

`take` in [`sql-products.ts`](products/sql-products.ts) lowers the stock only `WHERE stock >= quantity`, and returns whether that changed a row. Two people who want the last cup can't both get it, because the check and the change are one statement.

### The rules don't know about HTTP

[`orders.ts`](orders/orders.ts) throws `UnknownProduct` and `OutOfStock`. [`routes.ts`](orders/routes.ts) says that these are a 404 and a 409. So the rules can be read, tested and used without a request.

### Tests without a mail server

[`create-app.ts`](create-app.ts) gets the database and the mailer from outside. [`app.ts`](app.ts) passes the real ones, and the [test](shop.test.ts) a database in memory and an `Outbox` that keeps the emails.

## Read more

- [Project structure](../../docs/project-structure.md)
- [Database](../../docs/database.md)
- [Testing](../../docs/testing.md)
