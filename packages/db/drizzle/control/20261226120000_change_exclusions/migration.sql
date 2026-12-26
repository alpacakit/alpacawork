-- What the change history leaves out: one list of rules, written as in a .gitignore. The changes themselves stay.
CREATE TABLE change_exclusions (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  revision INTEGER NOT NULL CHECK(revision > 0),
  rules TEXT NOT NULL
) STRICT;
--> statement-breakpoint
-- Claude Code fills this folder by itself with the skills of the account, so nobody made its changes.
INSERT INTO change_exclusions(id, revision, rules) VALUES (1, 1, '~/.claude/skills/synced/');
