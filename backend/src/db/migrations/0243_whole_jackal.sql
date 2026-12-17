CREATE TABLE `computer_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`computer_id` text NOT NULL,
	`person_id` text NOT NULL,
	`session_id` text,
	`kind` text NOT NULL,
	`level` text,
	`command` text,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `computer_audit_person` ON `computer_audit` (`person_id`,`at`);--> statement-breakpoint
CREATE TABLE `computer_audit_unlock` (
	`one` integer PRIMARY KEY NOT NULL
);
--> statement-breakpoint
-- PC-GRANTS-01: append-only, except inside the retention or erasure job (lib/computerAudit.ts).
CREATE TRIGGER `computer_audit_no_update` BEFORE UPDATE ON `computer_audit` BEGIN SELECT RAISE(ABORT, 'computer_audit is append-only'); END;--> statement-breakpoint
CREATE TRIGGER `computer_audit_no_delete` BEFORE DELETE ON `computer_audit` WHEN NOT EXISTS (SELECT 1 FROM `computer_audit_unlock`) BEGIN SELECT RAISE(ABORT, 'computer_audit is append-only'); END;
