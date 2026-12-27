CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0 -- goes up with each booking, see sql-bookings.ts
);

INSERT INTO rooms (id, name) VALUES ('oak', 'Oak'), ('birch', 'Birch');
