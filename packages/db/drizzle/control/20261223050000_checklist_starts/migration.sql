-- When a Run last began checking an item. Its next OK or NG copies the time into its own event, so this row only
-- matters between the two.
CREATE TABLE checklist_starts (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  item INTEGER NOT NULL CHECK(item > 0),
  run_id INTEGER NOT NULL REFERENCES runs(id),
  at TEXT NOT NULL,
  PRIMARY KEY(task_id, item, run_id)
) STRICT;
