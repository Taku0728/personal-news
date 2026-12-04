CREATE TABLE selection_runs (
  date TEXT PRIMARY KEY NOT NULL,
  prepared_at TEXT NOT NULL,
  candidates TEXT NOT NULL,
  review TEXT,
  reviewed_at TEXT
);
