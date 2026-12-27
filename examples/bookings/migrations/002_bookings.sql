CREATE TABLE bookings (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms (id),
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  starts_at TEXT NOT NULL, -- in UTC, such as 2027-03-01T09:00:00.000Z, so that text sorts by time
  ends_at TEXT NOT NULL
);

CREATE INDEX bookings_by_room ON bookings (room_id, starts_at);
