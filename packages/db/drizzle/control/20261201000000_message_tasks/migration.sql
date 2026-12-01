ALTER TABLE requests ADD COLUMN coordinator_tasks_set INTEGER NOT NULL DEFAULT 0
  CHECK(coordinator_tasks_set IN (0,1) AND (coordinator_tasks_set=0 OR coordinator_turn_no IS NOT NULL));
--> statement-breakpoint
UPDATE runs SET record=json_remove(record,'$.message.tasks')
  WHERE conversation_id IS NOT NULL AND json_type(record,'$.message.tasks') IS NOT NULL;
