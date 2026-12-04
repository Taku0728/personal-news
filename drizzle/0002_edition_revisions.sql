CREATE TABLE edition_revisions (
  revision INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  contents TEXT NOT NULL,
  replaced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TRIGGER retain_previous_edition AFTER UPDATE OF contents ON editions
WHEN OLD.contents <> NEW.contents
BEGIN
  INSERT INTO edition_revisions(date, contents) VALUES(OLD.date, OLD.contents);
END;
