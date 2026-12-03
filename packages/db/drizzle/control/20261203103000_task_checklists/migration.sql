-- Catalog revisions are append-only. The sequence of an add supplies a workspace-wide check ID.
CREATE TABLE check_catalog_events (
  seq INTEGER PRIMARY KEY,
  project_task_id TEXT REFERENCES tasks(id),
  entry TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('folder', 'added', 'changed', 'deleted', 'promoted', 'followed', 'overridden', 'unfollowed')),
  definition TEXT CHECK(definition IS NULL OR json_valid(definition)),
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK(json_valid(actor)),
  source_task_id TEXT REFERENCES tasks(id),
  run_id TEXT
) STRICT;
--> statement-breakpoint
CREATE INDEX check_catalog_entry ON check_catalog_events(entry, seq DESC);
--> statement-breakpoint
CREATE INDEX check_catalog_project_revision ON check_catalog_events(project_task_id, seq DESC);
--> statement-breakpoint
-- The ordered facts used to rebuild the current checklist or any submitted snapshot.
CREATE TABLE checklist_events (
  seq INTEGER PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  item INTEGER NOT NULL CHECK(item > 0),
  kind TEXT NOT NULL CHECK(kind IN ('added', 'ok', 'ng', 'reopened', 'dropped')),
  at TEXT NOT NULL,
  run_id TEXT,
  because TEXT,
  detail TEXT NOT NULL CHECK(json_valid(detail))
) STRICT;
--> statement-breakpoint
CREATE INDEX checklist_events_task ON checklist_events(task_id, seq);
--> statement-breakpoint
CREATE INDEX checklist_events_item ON checklist_events(task_id, item, seq);
--> statement-breakpoint
CREATE UNIQUE INDEX checklist_item_identity ON checklist_events(task_id, item) WHERE kind='added';
--> statement-breakpoint
CREATE UNIQUE INDEX checklist_trial_identity ON checklist_events(json_extract(detail, '$.trial.id'))
  WHERE json_type(detail, '$.trial.id') = 'text';
--> statement-breakpoint
CREATE TABLE checklist_reviews (
  request_id TEXT NOT NULL REFERENCES requests(id),
  item INTEGER NOT NULL CHECK(item > 0),
  version INTEGER NOT NULL CHECK(version > 0),
  generation INTEGER NOT NULL CHECK(generation >= 0),
  PRIMARY KEY(request_id, item)
) STRICT;
--> statement-breakpoint
CREATE TABLE checklist_submissions (
  log_id TEXT NOT NULL REFERENCES task_log(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  through INTEGER NOT NULL CHECK(through >= 0),
  PRIMARY KEY(log_id, task_id)
) STRICT;
--> statement-breakpoint
CREATE TRIGGER check_catalog_events_update BEFORE UPDATE ON check_catalog_events
BEGIN SELECT RAISE(ABORT,'check_catalog_events are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER check_catalog_events_delete BEFORE DELETE ON check_catalog_events
BEGIN SELECT RAISE(ABORT,'check_catalog_events are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_events_update BEFORE UPDATE ON checklist_events
BEGIN SELECT RAISE(ABORT,'checklist_events are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_events_delete BEFORE DELETE ON checklist_events
BEGIN SELECT RAISE(ABORT,'checklist_events are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_reviews_update BEFORE UPDATE ON checklist_reviews
BEGIN SELECT RAISE(ABORT,'checklist_reviews are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_reviews_delete BEFORE DELETE ON checklist_reviews
BEGIN SELECT RAISE(ABORT,'checklist_reviews are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_submissions_update BEFORE UPDATE ON checklist_submissions
BEGIN SELECT RAISE(ABORT,'checklist_submissions are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_submissions_delete BEFORE DELETE ON checklist_submissions
BEGIN SELECT RAISE(ABORT,'checklist_submissions are immutable'); END;
--> statement-breakpoint
SELECT alpacawork_data_migration('task-checklists-v1');
