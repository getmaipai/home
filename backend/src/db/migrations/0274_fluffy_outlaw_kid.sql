ALTER TABLE `note_proposals` ADD `proposer_turn_id` text;--> statement-breakpoint
ALTER TABLE `note_proposals` ADD `summary` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `note_proposals` ADD `decided_at` text;--> statement-breakpoint
CREATE INDEX `note_proposals_status_owner` ON `note_proposals` (`status`, `vault_scope`, `owner_person_id`);
