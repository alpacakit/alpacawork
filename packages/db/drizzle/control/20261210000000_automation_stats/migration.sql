ALTER TABLE automations ADD COLUMN total_calls INTEGER NOT NULL DEFAULT 0 CHECK(total_calls>=0);
--> statement-breakpoint
ALTER TABLE automations ADD COLUMN total_duration_ms INTEGER NOT NULL DEFAULT 0 CHECK(total_duration_ms>=0);
--> statement-breakpoint
ALTER TABLE automations ADD COLUMN total_tokens INTEGER NOT NULL DEFAULT 0 CHECK(total_tokens>=0);
