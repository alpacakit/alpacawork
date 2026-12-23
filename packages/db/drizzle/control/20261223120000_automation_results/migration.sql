-- How a finished live run's result reaches the person: 'list' (in the automations tab), 'urgent' (there, and notified),
-- 'task' (a task it handed work to reports to the person itself). NULL: only in the run history.
ALTER TABLE automation_runs ADD COLUMN delivery TEXT CHECK(delivery IN ('list','urgent','task'));
--> statement-breakpoint
UPDATE automation_runs SET delivery=CASE WHEN notify=1 THEN 'urgent' ELSE 'list' END
  WHERE mode='live' AND state='done' AND (notify=1 OR EXISTS(SELECT 1 FROM automation_run_data d
    WHERE d.automation_id=automation_runs.automation_id AND d.run_number=automation_runs.number AND d.report IS NOT NULL));
--> statement-breakpoint
CREATE INDEX automation_run_delivery ON automation_runs(automation_id,number DESC,delivery) WHERE delivery IS NOT NULL;
--> statement-breakpoint
DROP INDEX automation_done_notification;
--> statement-breakpoint
DROP INDEX automation_live_notification;
--> statement-breakpoint
-- What the person chose for an automation's results, and the last run whose result they have seen. No row: the defaults.
CREATE TABLE automation_results (
  automation_id TEXT PRIMARY KEY REFERENCES automations(id),
  choice TEXT NOT NULL DEFAULT 'urgent' CHECK(choice IN ('urgent','list','history')),
  read_run INTEGER NOT NULL DEFAULT 0 CHECK(read_run>=0)
) STRICT;
--> statement-breakpoint
-- Results from before this list count as seen.
INSERT INTO automation_results(automation_id,read_run)
  SELECT automation_id,max(number) FROM automation_runs WHERE delivery IS NOT NULL GROUP BY automation_id;
