CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  written_at BIGINT NOT NULL
);

CREATE INDEX notes_written_at ON notes (written_at);
