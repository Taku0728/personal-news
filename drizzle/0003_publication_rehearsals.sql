CREATE TABLE rehearsal_a_editions (
  date TEXT PRIMARY KEY NOT NULL,
  contents TEXT NOT NULL,
  saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TABLE rehearsal_a_selection_runs (
  date TEXT PRIMARY KEY NOT NULL,
  prepared_at TEXT NOT NULL,
  candidates TEXT NOT NULL,
  review TEXT,
  reviewed_at TEXT
);
--> statement-breakpoint
CREATE TABLE rehearsal_b_editions (
  date TEXT PRIMARY KEY NOT NULL,
  contents TEXT NOT NULL,
  saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TABLE rehearsal_b_selection_runs (
  date TEXT PRIMARY KEY NOT NULL,
  prepared_at TEXT NOT NULL,
  candidates TEXT NOT NULL,
  review TEXT,
  reviewed_at TEXT
);
