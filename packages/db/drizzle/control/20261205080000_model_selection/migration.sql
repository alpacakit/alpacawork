CREATE TABLE model_catalog_versions (
  version INTEGER PRIMARY KEY,
  fetched_at TEXT NOT NULL,
  etag TEXT,
  coverage TEXT NOT NULL,
  digest TEXT NOT NULL,
  models TEXT NOT NULL CHECK(json_type(models)='array')
) STRICT;
--> statement-breakpoint
ALTER TABLE placements ADD COLUMN ai_explicit INTEGER CHECK(ai_explicit IN (0,1));
--> statement-breakpoint
ALTER TABLE requests ADD COLUMN stage TEXT CHECK(stage IS NULL OR (stage IN ('research','design','build','fix','review','write') AND mode='new'));
--> statement-breakpoint
ALTER TABLE requests ADD COLUMN model_selection TEXT CHECK(model_selection IS NULL OR
  (json_type(model_selection)='object' AND stage IS NOT NULL AND ai_explicit=0 AND ai_prefix IS NULL));
--> statement-breakpoint
CREATE TRIGGER request_model_selection_immutable BEFORE UPDATE OF stage,model_selection ON requests
WHEN NEW.stage IS NOT OLD.stage OR NEW.model_selection IS NOT OLD.model_selection
BEGIN SELECT RAISE(ABORT,'request model selection is immutable'); END;
--> statement-breakpoint
CREATE INDEX requests_model_stage ON requests(stage,submitted_at) WHERE model_selection IS NOT NULL;
--> statement-breakpoint
CREATE INDEX requests_model_placement ON requests(placement_id) WHERE model_selection IS NOT NULL;
--> statement-breakpoint
CREATE INDEX requests_model_rung ON requests(stage,json_extract(model_selection,'$.model'),
  json_extract(model_selection,'$.effort'),submitted_at) WHERE model_selection IS NOT NULL;
--> statement-breakpoint
CREATE INDEX requests_model_trial ON requests(stage,submitted_at)
WHERE model_selection IS NOT NULL AND json_extract(model_selection,'$.reason')='trial';
--> statement-breakpoint
CREATE INDEX result_decisions_model_result ON result_decisions(subject_request_id,subject_run_id,subject_log_id,at);
--> statement-breakpoint
CREATE INDEX task_log_model_result ON task_log(json_extract(entry,'$.runId'),ordinal)
WHERE kind='asked' OR (kind='reported' AND json_extract(entry,'$.toState') IN ('waiting','done'));
--> statement-breakpoint
CREATE INDEX runs_model_setting ON runs(json_extract(record,'$.agent'),json_extract(record,'$.launch.values.model'),id DESC)
WHERE json_extract(record,'$.ended_at') IS NOT NULL;
