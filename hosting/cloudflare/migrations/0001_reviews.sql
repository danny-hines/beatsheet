-- Only this pointer makes a video visible. A failed upload leaves the previous cut online.
CREATE TABLE reviews (
  id TEXT PRIMARY KEY,
  revision TEXT NOT NULL,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  comments INTEGER NOT NULL,
  object TEXT NOT NULL,
  size INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX review_expiry ON reviews(expires);

-- Keep a cleanup record until R2 has acknowledged deletion, even if the link was revoked.
CREATE TABLE uploads (
  id TEXT NOT NULL,
  revision TEXT NOT NULL,
  previous TEXT,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  comments INTEGER NOT NULL,
  days INTEGER NOT NULL,
  size INTEGER NOT NULL,
  object TEXT NOT NULL,
  upload TEXT NOT NULL,
  committed INTEGER NOT NULL DEFAULT 0,
  delete_at INTEGER NOT NULL,
  PRIMARY KEY (id, revision)
);
CREATE INDEX upload_expiry ON uploads(delete_at);

CREATE TABLE feedback (
  id TEXT PRIMARY KEY,
  review TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  by TEXT NOT NULL,
  text TEXT NOT NULL,
  t REAL NOT NULL,
  createdAt TEXT NOT NULL,
  approved INTEGER NOT NULL
);
CREATE INDEX review_notes ON feedback(review, revision);
-- Latest feedback for idle polling, in insertion order across revisions.
CREATE INDEX review_inbox ON feedback(review);
