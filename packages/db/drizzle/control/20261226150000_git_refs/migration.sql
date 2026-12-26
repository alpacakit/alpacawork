-- A commit or pull request itself, named by its whole SHA or its address. Deliverable parts and history entries only
-- name it; what is known of it is kept here once: where it is hosted (a commit), the commit that merged it (a pull
-- request), the local repository its files were read from, and the commit that took its place.
CREATE TABLE git_refs_new (
  ref TEXT PRIMARY KEY,
  remote TEXT,
  merge_sha TEXT,
  repo TEXT,
  patch_id TEXT,
  replaced_by TEXT,
  CHECK(merge_sha IS NULL OR (ref GLOB '*://*' AND remote IS NULL))
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
INSERT INTO git_refs_new(ref,merge_sha,repo,patch_id,replaced_by)
SELECT CASE WHEN r.ref GLOB '*://*' THEN r.ref ELSE r.sha END, CASE WHEN r.ref GLOB '*://*' THEN r.sha END, r.repo, r.patch_id,
  coalesce((SELECT n.sha FROM git_refs n WHERE n.ref=r.replaced_by), r.replaced_by)
FROM git_refs r;
--> statement-breakpoint
INSERT INTO git_refs_new(ref,remote)
SELECT lower(ref), coalesce(max(CASE WHEN (lower(repo) GLOB 'http*://github.com/*' OR lower(repo) GLOB 'git@github.com:*') AND repo NOT GLOB '*[?#]*' THEN repo END), max(repo)) FROM deliverable_parts WHERE kind='commit' GROUP BY lower(ref)
ON CONFLICT(ref) DO UPDATE SET remote=excluded.remote;
--> statement-breakpoint
CREATE TABLE git_ref_files_new (ref TEXT NOT NULL REFERENCES git_refs(ref) ON DELETE CASCADE, path TEXT NOT NULL, PRIMARY KEY(ref, path)) STRICT, WITHOUT ROWID;
--> statement-breakpoint
INSERT OR IGNORE INTO git_ref_files_new(ref,path)
SELECT CASE WHEN r.ref GLOB '*://*' THEN r.ref ELSE r.sha END, f.path FROM git_ref_files f JOIN git_refs r USING(ref);
--> statement-breakpoint
DROP TRIGGER change_history_update;
--> statement-breakpoint
DROP TRIGGER change_history_search_delete;
--> statement-breakpoint
DROP TRIGGER change_history_delete;
--> statement-breakpoint
-- A commit recorded in short takes its whole SHA where exactly one is known.
UPDATE change_history SET target_id=(SELECT g.ref FROM git_refs_new g WHERE g.ref>=change_history.target_id AND g.ref<change_history.target_id||'g')
WHERE action='committed' AND length(target_id)<40
  AND (SELECT count(*) FROM git_refs_new g WHERE g.ref>=change_history.target_id AND g.ref<change_history.target_id||'g')=1;
--> statement-breakpoint
-- Of two entries for one commit or one merge, the one that says which Run made it stays, else the first.
DELETE FROM change_history WHERE seq IN (SELECT seq FROM (
  SELECT seq, row_number() OVER (PARTITION BY action, target_id ORDER BY run_id IS NULL, seq) AS nth
  FROM change_history WHERE action IN ('committed','merged')) WHERE nth>1);
--> statement-breakpoint
CREATE TRIGGER change_history_delete BEFORE DELETE ON change_history
WHEN OLD.kind NOT IN ('skill', 'file') AND OLD.action NOT IN ('uncommitted', 'committed')
BEGIN SELECT RAISE(ABORT,'change history is immutable'); END;
--> statement-breakpoint
CREATE TRIGGER change_history_search_delete AFTER DELETE ON change_history
BEGIN
  INSERT INTO change_history_search(change_history_search, rowid, title, target_id, git_branch)
  VALUES ('delete', OLD.seq, OLD.title, OLD.target_id, OLD.git_branch);
END;
--> statement-breakpoint
CREATE TRIGGER change_history_update BEFORE UPDATE ON change_history
WHEN (OLD.kind NOT IN ('skill', 'file') AND OLD.action <> 'uncommitted'
    AND NOT (OLD.action = 'committed' AND OLD.run_id IS NULL AND OLD.work_copy IS NOT NULL))
  OR NEW.seq <> OLD.seq OR NEW.title <> OLD.title OR NEW.target_id <> OLD.target_id
BEGIN SELECT RAISE(ABORT,'change history is immutable'); END;
--> statement-breakpoint
INSERT INTO change_history_search(change_history_search) VALUES('rebuild');
--> statement-breakpoint
DROP INDEX change_history_commit;
--> statement-breakpoint
-- A commit is made once, and a pull request merged once, whoever tells of it.
CREATE UNIQUE INDEX change_history_commit ON change_history(target_id) WHERE action = 'committed';
--> statement-breakpoint
CREATE UNIQUE INDEX change_history_merge ON change_history(target_id) WHERE action = 'merged';
--> statement-breakpoint
DROP TABLE git_ref_files;
--> statement-breakpoint
DROP TABLE git_refs;
--> statement-breakpoint
ALTER TABLE git_refs_new RENAME TO git_refs;
--> statement-breakpoint
ALTER TABLE git_ref_files_new RENAME TO git_ref_files;
--> statement-breakpoint
CREATE INDEX git_refs_patch ON git_refs(patch_id) WHERE patch_id IS NOT NULL;
--> statement-breakpoint
-- `ref` names what a part points at: a commit, a pull request or a page, and for a file the pull request whose diff it holds.
CREATE TABLE deliverable_parts_new (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('file','commit','pr','url')),
  blob TEXT REFERENCES blobs(digest),
  path TEXT,
  ref TEXT,
  source_version_id INTEGER,
  source_label TEXT,
  area_x INTEGER, area_y INTEGER, area_w INTEGER, area_h INTEGER,
  CHECK((kind = 'file') = (blob IS NOT NULL) AND (kind = 'file') = (path IS NOT NULL)),
  CHECK(kind = 'file' OR ref IS NOT NULL),
  FOREIGN KEY(source_version_id,source_label) REFERENCES version_parts(version_id,label),
  CHECK((source_version_id IS NULL) = (source_label IS NULL)),
  CHECK((area_x IS NULL AND area_y IS NULL AND area_w IS NULL AND area_h IS NULL)
     OR (source_version_id IS NOT NULL AND area_x IS NOT NULL AND area_y IS NOT NULL
         AND area_w IS NOT NULL AND area_h IS NOT NULL AND area_x >= 0 AND area_y >= 0 AND area_w > 0 AND area_h > 0))
) STRICT;
--> statement-breakpoint
-- The history names the pull request of each saved diff it recorded; one from before it did is filed as owner/repository/pull-N.diff.
-- Trimming the characters of "N.diff" from the end leaves "owner/repository/pull-", also where the repository's own name begins with "pull-".
INSERT INTO deliverable_parts_new(id,kind,blob,path,ref,source_version_id,source_label,area_x,area_y,area_w,area_h)
SELECT p.id, p.kind, p.blob, p.path,
  CASE p.kind WHEN 'commit' THEN lower(p.ref)
    WHEN 'file' THEN coalesce(pull.ref, CASE WHEN p.source_version_id IS NULL AND name.stem GLOB '[^/]*/[^/]*/pull-' AND name.stem NOT GLOB '*/*/*/*'
        AND name.rest GLOB '[1-9]*.diff' AND name.rest NOT GLOB '*[^0-9]*.diff'
      THEN 'https://github.com/' || lower(substr(name.stem, 1, length(name.stem) - length('/pull-'))) || '/pull/' || replace(name.rest, '.diff', '') END)
    ELSE p.ref END,
  p.source_version_id, p.source_label, p.area_x, p.area_y, p.area_w, p.area_h
FROM deliverable_parts p LEFT JOIN (
  SELECT id, rtrim(path, '.0123456789dif') AS stem, substr(path, length(rtrim(path, '.0123456789dif')) + 1) AS rest FROM deliverable_parts
) name ON name.id=p.id LEFT JOIN (
  SELECT v.part_id, h.target_id AS ref, min(h.seq) FROM change_history h
  JOIN version_parts v ON v.version_id=h.deliverable_version_id AND v.label=h.deliverable_part GROUP BY v.part_id
) pull ON pull.part_id=p.id;
--> statement-breakpoint
DROP TRIGGER version_parts_whole;
--> statement-breakpoint
DROP TABLE deliverable_parts;
--> statement-breakpoint
ALTER TABLE deliverable_parts_new RENAME TO deliverable_parts;
--> statement-breakpoint
CREATE TRIGGER version_parts_whole BEFORE INSERT ON version_parts WHEN NEW.role='whole' BEGIN
  SELECT RAISE(ABORT,'A crop must be a change part') WHERE EXISTS
    (SELECT 1 FROM deliverable_parts WHERE id=NEW.part_id AND source_version_id IS NOT NULL);
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_parts_update BEFORE UPDATE ON deliverable_parts BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_parts_delete BEFORE DELETE ON deliverable_parts BEGIN
  SELECT RAISE(ABORT,'Immutable record');
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_parts_source BEFORE INSERT ON deliverable_parts WHEN NEW.source_version_id IS NOT NULL BEGIN
  SELECT RAISE(ABORT,'Invalid source part') WHERE NOT EXISTS
    (SELECT 1 FROM version_parts WHERE version_id=NEW.source_version_id AND role='whole' AND label=NEW.source_label);
END;
--> statement-breakpoint
CREATE TRIGGER deliverable_parts_commit BEFORE INSERT ON deliverable_parts WHEN NEW.kind = 'commit' BEGIN
  SELECT RAISE(ABORT,'Unknown commit') WHERE NOT EXISTS (SELECT 1 FROM git_refs WHERE ref=NEW.ref);
END;
