DROP TRIGGER task_log_update;
--> statement-breakpoint
SELECT alpacawork_data_migration('placement-adapters-v1');
--> statement-breakpoint
CREATE TRIGGER task_log_update BEFORE UPDATE ON task_log
BEGIN SELECT RAISE(ABORT,'task log is immutable'); END;
