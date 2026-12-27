CREATE TABLE links (
  code TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL -- in UTC, so that text sorts by time
);

CREATE INDEX links_by_end ON links (expires_at);
