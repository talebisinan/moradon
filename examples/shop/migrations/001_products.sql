CREATE TABLE products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price INTEGER NOT NULL, -- in cents
  stock INTEGER NOT NULL
);

INSERT INTO products (id, name, price, stock) VALUES
  ('teapot', 'Teapot', 2400, 3),
  ('cup', 'Cup', 650, 12);
