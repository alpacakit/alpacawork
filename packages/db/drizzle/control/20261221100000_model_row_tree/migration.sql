-- This migration owns the conversion from role-based rules to stable row IDs.
CREATE TEMP TABLE model_ancestry AS
WITH RECURSIVE ancestors(scope, id, depth) AS (
  SELECT external_id, id, 0 FROM tasks WHERE kind='project'
  UNION ALL
  SELECT a.scope, t.parent_id, a.depth+1 FROM ancestors a JOIN tasks t ON t.id=a.id
  WHERE t.parent_id IS NOT NULL AND a.depth<32
)
SELECT a.scope, t.external_id AS ancestor, a.depth FROM ancestors a JOIN tasks t ON t.id=a.id
WHERE t.kind='project'
UNION ALL SELECT external_id, NULL, 100 FROM tasks WHERE kind='project'
UNION ALL SELECT NULL, NULL, 100;
CREATE INDEX temp.model_ancestry_scope ON model_ancestry(scope, ancestor);

CREATE TEMP TABLE model_picks AS
SELECT 'placements' AS owner, id, model_pick AS pick FROM placements WHERE model_pick IS NOT NULL
UNION ALL SELECT 'requests', id, model_pick FROM requests WHERE model_pick IS NOT NULL;

CREATE TEMP VIEW model_pick_inputs AS
SELECT owner, id, pick->>'$.project' AS project, '$.input' AS path, pick->'$.input' AS input
FROM model_picks WHERE owner='placements'
UNION ALL
SELECT owner, id, pick->>'$.project', '$.inputs.request', pick->'$.inputs.request'
FROM model_picks WHERE owner='requests'
UNION ALL
SELECT owner, id, pick->>'$.project', '$.inputs.placement.input', pick->'$.inputs.placement.input'
FROM model_picks WHERE pick->'$.inputs.placement.input' IS NOT NULL;

CREATE TEMP TABLE model_names AS
WITH latest AS (
  SELECT project, content, change_id, version, row_number() OVER (PARTITION BY project ORDER BY version DESC) AS priority
  FROM model_rule_versions WHERE kind='policy' AND state='normal'
), declared AS (
  SELECT project, w.value AS name,
    (SELECT json_extract(d.value, '$.text') FROM json_each(l.content, '$.descriptions') d
      WHERE json_extract(d.value, '$.work')=w.value LIMIT 1) AS description,
    l.project IS NULL AND l.version=1 AND l.change_id='initial-model-rules' AS initial
  FROM latest l, json_each(l.content, '$.works') w WHERE priority=1
), seeds(name, description, sort) AS (VALUES
  ('指揮する', 'タスクの責任者として進め、結果を判断する', 1),
  ('考える', '進め方・構成・設計を決めて返す', 2),
  ('実行する', '決まったやり方に沿って、作る・調べる', 3),
  ('点検する', 'できた物を、頼まれた内容と照らして確かめる', 4)
), used AS (
  SELECT project, name, max(description) AS description FROM (
    SELECT project, work AS name, json_extract(content, '$.description') AS description
    FROM model_rule_versions WHERE kind='order' AND work<>'*'
    UNION ALL SELECT pick->>'$.project', pick->>'$.key.work', NULL FROM model_picks
    UNION ALL SELECT project, input->>'$.work', NULL FROM model_pick_inputs
    UNION ALL SELECT c.value->>'$.project', c.value->>'$.key.work', NULL
      FROM model_pick_inputs i, json_each(i.input, '$.policyCandidates') c
  ) WHERE name IS NOT NULL GROUP BY project, name
), live AS (
  SELECT d.project, d.name, coalesce(d.description, u.description, '') AS description, 5 AS sort
    FROM declared d LEFT JOIN used u ON u.project IS d.project AND u.name=d.name
  WHERE (d.project IS NOT NULL OR d.name NOT IN (SELECT name FROM seeds))
    AND (NOT d.initial OR EXISTS (SELECT 1 FROM used WHERE name=d.name))
  UNION ALL SELECT NULL, name, description, sort FROM seeds
), names AS (
  SELECT * FROM live
  UNION ALL
  SELECT u.project, u.name, coalesce(u.description, ''), 6 FROM used u
  WHERE NOT EXISTS (
    SELECT 1 FROM live l JOIN model_ancestry a ON a.ancestor IS l.project
    WHERE a.scope IS u.project AND l.name=u.name
  )
)
SELECT project, name, description, 'W' || row_number() OVER (ORDER BY sort, project, name) AS work
FROM names n WHERE NOT EXISTS (
  SELECT 1 FROM names owner JOIN model_ancestry a ON a.ancestor IS owner.project
  WHERE a.scope IS n.project AND a.depth<>0 AND owner.project IS NOT n.project AND owner.name=n.name
);

CREATE TEMP VIEW model_name_lookup AS
SELECT a.scope, n.name, n.work FROM model_ancestry a JOIN model_names n ON n.project IS a.ancestor;

CREATE TABLE model_rule_versions_new (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('row', 'order')),
  project TEXT REFERENCES tasks(external_id) CHECK (project IS NULL OR project GLOB 'P[1-9]*'),
  coordinator INTEGER NOT NULL CHECK (coordinator IN (0, 1)),
  work TEXT CHECK (work IS NULL OR (work GLOB 'W[1-9]*' AND substr(work,2) NOT GLOB '*[^0-9]*')),
  target TEXT CHECK (target IS NULL OR json_valid(target)),
  version INTEGER NOT NULL CHECK (version > 0),
  content TEXT NOT NULL CHECK (json_valid(content)),
  state TEXT NOT NULL CHECK (state IN ('normal', 'trial', 'temporary')),
  expires_at TEXT,
  return_version INTEGER CHECK (return_version > 0 AND return_version < version),
  trial TEXT CHECK (trial IS NULL OR json_valid(trial)),
  origin TEXT NOT NULL CHECK (origin IN ('user', 'approved', 'automatic')),
  reason TEXT,
  change_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (kind <> 'row' OR (work IS NOT NULL AND target IS NULL AND coordinator=0 AND state='normal')),
  CHECK (coordinator=0 OR (project IS NULL AND work IS NULL AND target IS NULL)),
  CHECK (target IS NULL OR work IS NOT NULL),
  CHECK ((state='normal' AND expires_at IS NULL AND return_version IS NULL AND trial IS NULL) OR
         (state<>'normal' AND expires_at IS NOT NULL AND expires_at>created_at AND (state='trial')=(trial IS NOT NULL)))
) STRICT;

CREATE TEMP VIEW model_old_orders AS
SELECT v.*, n.work AS row_id, (v.role='coordinator') AS screen,
  CASE json_extract(v.target, '$.kind')
    WHEN 'check' THEN json_object('kind','check','project',json_extract(v.target,'$.project'),
      'check',json_extract(v.target,'$.check'),'folder',json_extract(v.target,'$.folder'))
    WHEN 'folder' THEN json_object('kind','folder','folder',json_extract(v.target,'$.folder'))
  END AS new_target
FROM model_rule_versions v LEFT JOIN model_name_lookup n ON n.scope IS v.project AND n.name=v.work
WHERE v.kind='order';

-- All versions of the winning role stay together, so version numbers and expiry return points remain valid.
INSERT INTO model_rule_versions_new
  (id, kind, project, coordinator, work, target, version, content, state, expires_at, return_version, trial, origin, reason, change_id, created_at)
WITH ranked AS (
  SELECT *, dense_rank() OVER (PARTITION BY project, screen, row_id, new_target
    ORDER BY CASE WHEN work='*' AND role='owner' OR work<>'*' AND role='make' THEN 0
      WHEN role='*' THEN 1 WHEN role='owner' THEN 2 WHEN role='review' THEN 3 ELSE 4 END) AS priority
  FROM model_old_orders
)
SELECT id, 'order', project, screen, row_id, new_target, version,
  json_set(json_remove(content, '$.description'),
    '$.exclude', json((SELECT json_group_array(json_remove(x.value, '$.allowWork'))
      FROM json_each(content, '$.exclude') x WHERE json_remove(x.value, '$.allowWork')<>'{}')),
    '$.preferTo', json(CASE WHEN new_target IS NULL AND row_id IS NOT NULL THEN coalesce(content->'$.preferTo','[]') ELSE '[]' END)),
  state, expires_at, return_version, trial, origin, reason, change_id, created_at
FROM ranked WHERE priority=1;

-- Allocate version IDs beyond the old high-water mark, including discarded records.
INSERT INTO model_rule_versions_new
  (id, kind, project, coordinator, work, version, content, state, origin, reason, change_id, created_at)
SELECT (SELECT coalesce(max(id),0) FROM model_rule_versions)+CAST(substr(work,2) AS INTEGER),
  'row', project, 0, work, 1,
  json_object('name', CASE WHEN instr(name,'/') OR instr(name,'#')
      OR (name GLOB 'W[0-9]*' AND substr(name,2) NOT GLOB '*[^0-9]*')
      THEN substr(replace(replace(name,'/',' › '),'#','＃'),1,180) || ' (' || work || ')' ELSE name END,
    'description', description, 'parent', NULL, 'deleted', json('false')),
  'normal', 'automatic', 'Initialize work rows', 'model-row-tree', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM model_names;

-- Rewrite frozen snapshots, including nested policy candidates, with the same lookup used for orders.
CREATE TEMP TABLE model_inputs AS
SELECT i.owner, i.id, i.path,
  json_patch(i.input, json_object(
    'work', (SELECT work FROM model_name_lookup WHERE scope IS i.project AND name=i.input->>'$.work'),
    'exclude', json(CASE WHEN i.input->'$.exclude' IS NOT NULL THEN
      (SELECT json_group_array(json_remove(e.value,'$.allowWork')) FROM json_each(i.input,'$.exclude') e
        WHERE json_remove(e.value,'$.allowWork')<>'{}') END),
    'policyCandidates', json(CASE WHEN i.input->'$.policyCandidates' IS NOT NULL THEN
      (SELECT json_group_array(json_set(c.value, '$.key', json_object(
        'coordinator', json(CASE WHEN c.value->>'$.key.role'='coordinator' THEN 'true' ELSE 'false' END),
        'work', (SELECT work FROM model_name_lookup WHERE scope IS c.value->>'$.project' AND name=c.value->>'$.key.work'),
        'target', json(CASE WHEN c.value->>'$.key.work' IS NULL THEN NULL ELSE c.value->'$.key.target' END))))
       FROM json_each(i.input, '$.policyCandidates') c) END)
  )) AS input
FROM model_pick_inputs i;

UPDATE model_picks AS p SET pick=json_set(pick, '$.key', json_object(
  'coordinator', json(CASE WHEN pick->>'$.key.role'='coordinator' THEN 'true' ELSE 'false' END),
  'work', (SELECT work FROM model_name_lookup WHERE scope IS pick->>'$.project' AND name=pick->>'$.key.work'),
  'target', json(CASE WHEN EXISTS (SELECT 1 FROM model_name_lookup WHERE scope IS pick->>'$.project' AND name=pick->>'$.key.work')
    THEN pick->'$.key.target' END)));

UPDATE model_picks AS p SET pick=json_set(pick, '$.input', json(
  (SELECT input FROM model_inputs i WHERE i.owner=p.owner AND i.id=p.id AND i.path='$.input')))
WHERE owner='placements';

UPDATE model_picks AS p SET pick=json_set(
  json_patch(json_remove(pick, '$.policyVersions'), json_object('inputs', json_object('workSelector', pick->>'$.inputs.request.work'))),
  '$.inputs.request', json((SELECT input FROM model_inputs i WHERE i.owner=p.owner AND i.id=p.id AND i.path='$.inputs.request')),
  '$.workVersion', (SELECT id FROM model_rule_versions_new WHERE id=pick->>'$.workVersion'),
  '$.rootVersion', (SELECT id FROM model_rule_versions_new WHERE id=pick->>'$.rootVersion'),
  '$.excluded', json((SELECT json_group_array(json(e.value)) FROM json_each(pick, '$.excluded') e
    WHERE e.value->>'$.excludedBy.source'<>'policy')))
WHERE owner='requests';

UPDATE model_picks AS p SET pick=json_set(pick, '$.inputs.placement.input', json(
  (SELECT input FROM model_inputs i WHERE i.owner=p.owner AND i.id=p.id AND i.path='$.inputs.placement.input')))
WHERE EXISTS (SELECT 1 FROM model_inputs i WHERE i.owner=p.owner AND i.id=p.id AND i.path='$.inputs.placement.input');

DROP TRIGGER requests_immutable;
UPDATE placements SET model_pick=(SELECT pick FROM model_picks p WHERE p.owner='placements' AND p.id=placements.id)
WHERE model_pick IS NOT NULL;
UPDATE requests SET model_pick=(SELECT pick FROM model_picks p WHERE p.owner='requests' AND p.id=requests.id)
WHERE model_pick IS NOT NULL;
CREATE TRIGGER requests_immutable BEFORE UPDATE ON requests WHEN
  NEW.id IS NOT OLD.id OR NEW.task_id IS NOT OLD.task_id OR NEW.placement_id IS NOT OLD.placement_id
  OR NEW.placement_revision IS NOT OLD.placement_revision OR NEW.task_hash IS NOT OLD.task_hash
  OR NEW.conversation_id IS NOT OLD.conversation_id OR NEW.wait_cycle_id IS NOT OLD.wait_cycle_id
  OR NEW.reply_to IS NOT OLD.reply_to OR NEW.head_run_id IS NOT OLD.head_run_id OR NEW.mode IS NOT OLD.mode OR NEW.body IS NOT OLD.body
  OR NEW.answers_question IS NOT OLD.answers_question
  OR NEW.about_run_id IS NOT OLD.about_run_id OR NEW.purpose IS NOT OLD.purpose OR NEW.author IS NOT OLD.author OR NEW.submitted_at IS NOT OLD.submitted_at
  OR NEW.reason IS NOT OLD.reason OR NEW.model_pick IS NOT OLD.model_pick OR NEW.ai_explicit IS NOT OLD.ai_explicit OR NEW.ai_prefix IS NOT OLD.ai_prefix
BEGIN SELECT RAISE(ABORT,'request ownership is immutable'); END;

DROP TRIGGER change_history_update;
DROP TRIGGER change_history_delete;
-- A history effect has a mandatory foreign key to its saved model version.
DELETE FROM change_history WHERE kind='model-rule' AND after_model_version_id NOT IN (SELECT id FROM model_rule_versions_new);
UPDATE change_history SET
  target_id=(SELECT json_object('kind','order','project',v.project,'coordinator',
    json(CASE v.coordinator WHEN 1 THEN 'true' ELSE 'false' END),'work',v.work,'target',json(v.target))
    FROM model_rule_versions_new v WHERE v.id=after_model_version_id),
  before_model_version_id=(SELECT id FROM model_rule_versions_new WHERE id=before_model_version_id)
WHERE kind='model-rule';
CREATE TRIGGER change_history_update BEFORE UPDATE ON change_history
BEGIN SELECT RAISE(ABORT,'change history is immutable'); END;
CREATE TRIGGER change_history_delete BEFORE DELETE ON change_history
BEGIN SELECT RAISE(ABORT,'change history is immutable'); END;
INSERT INTO change_history_search(change_history_search) VALUES ('rebuild');

-- Keep confirmations and their original fingerprints. Only surviving version references appear in their receipts.
CREATE TEMP VIEW model_order_receipt_keys AS
SELECT DISTINCT o.project, o.role, o.work, o.target,
  json_object('kind','order','project',v.project,'coordinator',
    json(CASE v.coordinator WHEN 1 THEN 'true' ELSE 'false' END),'work',v.work,'target',json(v.target)) AS key
FROM model_old_orders o JOIN model_rule_versions_new v ON v.id=o.id;

UPDATE cli_operations AS op SET response_json=json_object('changeId', response_json->>'$.changeId',
  'rows', json((SELECT json_group_array(json_object('key',json(m.key),
    'latestVersion',r.value->>'$.latestVersion','activeVersion',r.value->>'$.activeVersion'))
    FROM json_each(op.response_json,'$.rows') r JOIN model_order_receipt_keys m
    ON r.value->>'$.key.kind'='order' AND m.project IS r.value->>'$.key.project'
      AND m.role=r.value->>'$.key.role' AND m.work=coalesce(r.value->>'$.key.work','*')
      AND m.target IS nullif(r.value->'$.key.target','null'))))
WHERE operation IN ('model/rules/set', 'model/rules/restore') AND status<400;

DROP VIEW model_order_receipt_keys;
DROP VIEW model_pick_inputs;
DROP TABLE model_inputs;
DROP TABLE model_picks;
DROP VIEW model_old_orders;
DROP VIEW model_name_lookup;
DROP TABLE model_names;
DROP TABLE model_ancestry;
DROP TABLE model_rule_versions;
ALTER TABLE model_rule_versions_new RENAME TO model_rule_versions;
CREATE UNIQUE INDEX model_rule_versions_key ON model_rule_versions
  (kind, coalesce(project,''), coordinator, coalesce(work,''), coalesce(target,''), version);
CREATE INDEX model_rule_versions_project ON model_rule_versions(project);
CREATE INDEX model_rule_versions_work ON model_rule_versions(work, version DESC) WHERE kind='row';
CREATE TRIGGER model_rule_versions_update BEFORE UPDATE ON model_rule_versions
BEGIN SELECT RAISE(ABORT,'model rule versions are immutable'); END;
CREATE TRIGGER model_rule_versions_delete BEFORE DELETE ON model_rule_versions
BEGIN SELECT RAISE(ABORT,'model rule versions are immutable'); END;
