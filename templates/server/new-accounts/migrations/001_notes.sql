CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  -- The notes go when the account does.
  owner_id TEXT NOT NULL REFERENCES moradon_accounts (id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  written_at BIGINT NOT NULL
);

CREATE INDEX notes_owner ON notes (owner_id, written_at);
