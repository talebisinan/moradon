CREATE TABLE messages (sender TEXT NOT NULL, text TEXT NOT NULL, at BIGINT NOT NULL);
CREATE INDEX messages_at ON messages (at);
