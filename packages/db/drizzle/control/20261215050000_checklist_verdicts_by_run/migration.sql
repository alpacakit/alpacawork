CREATE INDEX checklist_verdicts_run ON checklist_events(run_id) WHERE kind IN ('ok','ng');
