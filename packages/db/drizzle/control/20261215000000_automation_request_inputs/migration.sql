CREATE TABLE automation_task_inputs_next (
  request_id TEXT PRIMARY KEY REFERENCES requests(id),
  task_id TEXT NOT NULL REFERENCES tasks(external_id),
  data TEXT NOT NULL CHECK(json_valid(data)),
  saved_at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
INSERT INTO automation_task_inputs_next (request_id, task_id, data, saved_at)
SELECT req.id, old.task_id, old.data, old.saved_at
FROM automation_task_inputs old
JOIN requests req ON req.id = (
  SELECT r.id
  FROM requests r
  WHERE r.task_id = old.task_id
  ORDER BY r.submitted_at ASC, r.rowid ASC
  LIMIT 1
);
--> statement-breakpoint
DROP TABLE automation_task_inputs;
--> statement-breakpoint
ALTER TABLE automation_task_inputs_next RENAME TO automation_task_inputs;
--> statement-breakpoint
CREATE INDEX automation_task_inputs_task ON automation_task_inputs(task_id, saved_at);
--> statement-breakpoint
CREATE INDEX automation_task_inputs_saved ON automation_task_inputs(saved_at);
