CREATE TABLE checks (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  checked_at TEXT NOT NULL, -- in UTC, so that text sorts by time
  is_up INTEGER NOT NULL, -- 1 or 0
  milliseconds INTEGER NOT NULL
);

CREATE INDEX checks_by_site ON checks (url, checked_at);
