-- The changes the reader has yet to open, one row each: reading one removes it. What changed before this table is taken as
-- read. What the reader asked for themselves (by hand or through the coordinator) is never new to them, nor is a check
-- that only moved. Git work follows the task it belongs to, which says itself what is new.
-- `mark` is never given twice and grows with every change, whenever that change was made: whoever read a mark has read
-- what stood then, and nothing that came or changed since.
CREATE TABLE change_unread (
  mark INTEGER PRIMARY KEY AUTOINCREMENT,
  seq INTEGER NOT NULL UNIQUE REFERENCES change_history(seq) ON DELETE CASCADE
) STRICT;
--> statement-breakpoint
CREATE TRIGGER change_unread_insert AFTER INSERT ON change_history
WHEN NEW.kind <> 'git' AND NEW.minor = 0 AND coalesce(NEW.actor, '') NOT IN ('human', 'coordinator')
BEGIN
  INSERT INTO change_unread(seq) VALUES (NEW.seq);
END;
--> statement-breakpoint
-- A row that follows files is rewritten as they change: changed again, it is new again.
CREATE TRIGGER change_unread_update AFTER UPDATE OF at ON change_history
WHEN NEW.kind <> 'git' AND NEW.minor = 0 AND coalesce(NEW.actor, '') NOT IN ('human', 'coordinator')
BEGIN
  DELETE FROM change_unread WHERE seq = NEW.seq;
  INSERT INTO change_unread(seq) VALUES (NEW.seq);
END;
--> statement-breakpoint
-- Who changed the files can become known later.
CREATE TRIGGER change_unread_own AFTER UPDATE OF actor ON change_history
WHEN NEW.actor IN ('human', 'coordinator')
BEGIN
  DELETE FROM change_unread WHERE seq = NEW.seq;
END;
--> statement-breakpoint
ALTER TABLE change_groups DROP COLUMN seen_at;
