CREATE TABLE checklist_events_next (
  seq INTEGER PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  item INTEGER NOT NULL CHECK(item > 0),
  kind TEXT NOT NULL CHECK(kind IN ('added', 'ok', 'ng', 'reopened', 'excluded', 'started')),
  at TEXT NOT NULL,
  run_id TEXT,
  because TEXT,
  detail TEXT NOT NULL CHECK(json_valid(detail))
) STRICT;
--> statement-breakpoint
INSERT INTO checklist_events_next(seq, task_id, item, kind, at, run_id, because, detail)
SELECT seq, task_id, item, CASE kind WHEN 'dropped' THEN 'excluded' ELSE kind END, at, run_id, because, detail
FROM checklist_events;
--> statement-breakpoint
DROP TABLE checklist_events;
--> statement-breakpoint
ALTER TABLE checklist_events_next RENAME TO checklist_events;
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
CREATE TRIGGER checklist_events_update BEFORE UPDATE ON checklist_events
BEGIN SELECT RAISE(ABORT,'checklist_events are immutable'); END;
--> statement-breakpoint
CREATE TRIGGER checklist_events_delete BEFORE DELETE ON checklist_events
BEGIN SELECT RAISE(ABORT,'checklist_events are immutable'); END;
