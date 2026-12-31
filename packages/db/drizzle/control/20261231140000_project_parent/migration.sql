-- A project can move: its parent stays another project or none, as when it is created. tasks_parent_cycle keeps loops out.
DROP TRIGGER tasks_shape_update;
--> statement-breakpoint
CREATE TRIGGER tasks_shape_update BEFORE UPDATE OF kind,project_task_id,parent_id ON tasks BEGIN
  SELECT CASE WHEN NEW.kind IS NOT OLD.kind OR NEW.project_task_id IS NOT OLD.project_task_id
    THEN RAISE(ABORT,'task kind and project are immutable') END;
  SELECT CASE WHEN NEW.kind = 'project' AND NEW.parent_id IS NOT NULL
    AND (SELECT kind FROM tasks WHERE id = NEW.parent_id) IS NOT 'project'
    THEN RAISE(ABORT,'project parent must be a project') END;
  SELECT CASE WHEN NEW.kind = 'task' AND NEW.parent_id IS NOT NEW.project_task_id AND NOT EXISTS
    (SELECT 1 FROM tasks WHERE id = NEW.parent_id AND kind = 'task' AND project_task_id = NEW.project_task_id)
    THEN RAISE(ABORT,'task parent must be its project or a task of that project') END;
END;
