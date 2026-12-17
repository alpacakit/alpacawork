CREATE TABLE automation_run_folds (
  automation_id TEXT NOT NULL,
  number INTEGER NOT NULL CHECK(number>0),
  into_number INTEGER NOT NULL CHECK(into_number>0),
  PRIMARY KEY(automation_id,number),
  FOREIGN KEY(automation_id,into_number) REFERENCES automation_runs(automation_id,number) ON DELETE CASCADE,
  CHECK(number<>into_number)
) STRICT;
--> statement-breakpoint
CREATE INDEX automation_run_folds_into ON automation_run_folds(automation_id,into_number);
