DROP TRIGGER "runs_witness_update";
--> statement-breakpoint
CREATE TRIGGER runs_witness_update BEFORE UPDATE OF id,record ON runs BEGIN
  SELECT CASE WHEN NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id
    OR NEW.placement_id IS NOT OLD.placement_id OR NEW.request_id IS NOT OLD.request_id
    OR NEW.attempt IS NOT OLD.attempt
    OR (NEW.resumes_id IS NOT OLD.resumes_id AND NOT (OLD.state='queued' AND NEW.state='queued'))
    OR NEW.caller_run IS NOT OLD.caller_run
    OR NEW.conversation_id IS NOT OLD.conversation_id
    OR json_extract(NEW.record,'$.role') IS NOT json_extract(OLD.record,'$.role')
    OR json_type(NEW.record,'$.automation') IS NOT json_type(OLD.record,'$.automation')
    OR (json_extract(NEW.record,'$.automation') IS NOT json_extract(OLD.record,'$.automation') AND (
      json_type(NEW.record,'$.automation') != 'object'
      OR (SELECT count(*) FROM json_each(NEW.record,'$.automation')) != (SELECT count(*) FROM json_each(OLD.record,'$.automation'))
      OR EXISTS (
        SELECT 1 FROM json_each(NEW.record,'$.automation') n
        LEFT JOIN json_each(OLD.record,'$.automation') o ON o.key = n.key
        WHERE o.key IS NULL OR o.type IS NOT n.type OR o.value IS NOT n.value
      )
    ))
    OR json_extract(NEW.record,'$.created_at') IS NOT json_extract(OLD.record,'$.created_at')
    THEN RAISE(ABORT,'run ownership is immutable') END;
  SELECT CASE WHEN NEW.placement_id IS NOT NULL AND
    (SELECT task_id FROM placements WHERE id = NEW.placement_id) IS NOT NEW.task_id
    THEN RAISE(ABORT,'run placement witness mismatch') END;
  SELECT CASE WHEN NEW.request_id IS NOT NULL AND
    (SELECT task_id FROM requests WHERE id = NEW.request_id) IS NOT NEW.task_id
    THEN RAISE(ABORT,'run request witness mismatch') END;
  SELECT CASE WHEN json_extract(NEW.record,'$.supersededBy') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM runs successor WHERE 'R'||successor.id=json_extract(NEW.record,'$.supersededBy')
      AND successor.request_id=NEW.request_id AND successor.attempt>NEW.attempt)
    THEN RAISE(ABORT,'run successor must share its request') END;
  SELECT CASE WHEN NEW.into_id IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM runs WHERE id = CAST(substr(NEW.into_id,2) AS INTEGER) AND 'R' || id = NEW.into_id)
    THEN RAISE(ABORT,'run joined target missing') END;
END;
