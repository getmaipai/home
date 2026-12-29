CREATE TABLE `coding_change_journal` (
	`rev` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`session_id` text NOT NULL,
	`message_id` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `coding_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coding_change_journal_message_idx` ON `coding_change_journal` (`message_id`);--> statement-breakpoint
CREATE INDEX `coding_change_journal_session_idx` ON `coding_change_journal` (`session_id`,`rev`);--> statement-breakpoint
CREATE TABLE `coding_commands` (
	`person_id` text NOT NULL,
	`id` text NOT NULL,
	`fingerprint` text NOT NULL,
	`status` integer,
	`body` text,
	`created_at` text NOT NULL,
	PRIMARY KEY(`person_id`, `id`),
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `money_budgets` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`category` text NOT NULL,
	`monthly_cents` integer NOT NULL,
	`currency` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `money_budgets_person_idx` ON `money_budgets` (`person_id`);--> statement-breakpoint
CREATE TABLE `money_expenses` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`category` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`currency` text NOT NULL,
	`note` text,
	`spent_on` text NOT NULL,
	`created_at` text NOT NULL,
	`deleted_at` text,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `money_expenses_person_idx` ON `money_expenses` (`person_id`,`spent_on`);--> statement-breakpoint
ALTER TABLE `scheduled_tasks` ADD `skill_id` text;--> statement-breakpoint
CREATE TRIGGER `coding_messages_journal_ai` AFTER INSERT ON `coding_messages` BEGIN
  DELETE FROM coding_change_journal WHERE message_id = NEW.id;
  INSERT INTO coding_change_journal(session_id, message_id) VALUES (NEW.session_id, NEW.id);
END;
--> statement-breakpoint
CREATE TRIGGER `coding_messages_journal_au` AFTER UPDATE OF `parts` ON `coding_messages` BEGIN
  DELETE FROM coding_change_journal WHERE message_id = NEW.id;
  INSERT INTO coding_change_journal(session_id, message_id) VALUES (NEW.session_id, NEW.id);
END;
