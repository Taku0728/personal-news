CREATE TABLE editions (
  date TEXT PRIMARY KEY NOT NULL,
  contents TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE votes (
  article_id TEXT PRIMARY KEY NOT NULL,
  vote TEXT CHECK (vote IS NULL OR vote IN ('good', 'bad')),
  updated_at TEXT NOT NULL
);
