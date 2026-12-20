-- Add the per-automation edit approval setting and record its changes.
ALTER TABLE "automations" ADD COLUMN edit_approval TEXT NOT NULL DEFAULT 'manual'
  CHECK(edit_approval IN ('manual','auto'));
--> statement-breakpoint
DROP INDEX automation_change_version;
--> statement-breakpoint
DROP INDEX automation_change_message;
--> statement-breakpoint
DROP INDEX automation_change_enabled;
--> statement-breakpoint
ALTER TABLE "automation_changes" RENAME TO automation_changes_previous;
--> statement-breakpoint
CREATE TABLE "automation_changes" (
  automation_id TEXT NOT NULL REFERENCES automations(id),
  revision INTEGER NOT NULL CHECK(revision>0),
  kind TEXT NOT NULL CHECK(kind IN ('created','saved','enabled','disabled','restored','deleted','renamed','hook_created','hook_rotated','hook_deleted','approval_changed')),
  actor TEXT NOT NULL CHECK(actor IN ('human','coordinator','system','automation')),
  digest TEXT NOT NULL,
  acknowledgement TEXT CHECK(acknowledgement IS NULL OR json_valid(acknowledgement)),
  message_id TEXT REFERENCES requests(id),
  badge_match TEXT CHECK(badge_match IN ('match','mismatch','no_badge')),
  at TEXT NOT NULL,
  CHECK((kind='created')=(revision=1)),
  CHECK((message_id IS NULL)=(badge_match IS NULL)),
  FOREIGN KEY(automation_id,digest) REFERENCES automation_versions(automation_id,digest),
  PRIMARY KEY(automation_id,revision)
) STRICT;
--> statement-breakpoint
INSERT INTO automation_changes(automation_id,revision,kind,actor,digest,acknowledgement,message_id,badge_match,at)
SELECT automation_id,revision,kind,actor,digest,acknowledgement,message_id,badge_match,at FROM automation_changes_previous;
--> statement-breakpoint
DROP TABLE automation_changes_previous;
--> statement-breakpoint
CREATE INDEX automation_change_version ON automation_changes(automation_id,digest,revision) WHERE kind IN ('created','saved');
--> statement-breakpoint
CREATE INDEX automation_change_message ON automation_changes(message_id) WHERE message_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX automation_change_enabled ON automation_changes(automation_id) WHERE kind='enabled';
