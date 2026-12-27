-- A history entry already identifies its target. Only settings without a history entry need an operation and destination.
CREATE TABLE coordinator_changes (
  id INTEGER PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES requests(id),
  history_seq INTEGER REFERENCES change_history(seq),
  op_id TEXT REFERENCES cli_operations(op_id) DEFERRABLE INITIALLY DEFERRED,
  area TEXT CHECK(area IN ('general','ai','notifications','snippets','host','behavior','exclusions')),
  project TEXT REFERENCES tasks(external_id) CHECK(project IS NULL OR project GLOB 'P[1-9]*'),
  CHECK((history_seq IS NOT NULL AND op_id IS NULL AND area IS NULL AND project IS NULL)
     OR (history_seq IS NULL AND op_id IS NOT NULL AND area IS NOT NULL))
) STRICT;
--> statement-breakpoint
CREATE INDEX coordinator_changes_request ON coordinator_changes(request_id);
--> statement-breakpoint
CREATE UNIQUE INDEX coordinator_changes_history ON coordinator_changes(history_seq) WHERE history_seq IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX coordinator_changes_setting ON coordinator_changes(op_id,area,coalesce(project,'')) WHERE op_id IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER coordinator_changes_insert BEFORE INSERT ON coordinator_changes BEGIN
  SELECT RAISE(ABORT,'change requires a screen Request') WHERE NOT EXISTS
    (SELECT 1 FROM requests WHERE id=NEW.request_id AND conversation_id IS NOT NULL);
END;
--> statement-breakpoint
CREATE TRIGGER coordinator_changes_update BEFORE UPDATE ON coordinator_changes BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER coordinator_changes_delete BEFORE DELETE ON coordinator_changes BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
