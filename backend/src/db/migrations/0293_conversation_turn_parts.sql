-- CODE-08 step 1: lossless side table for the coding transcript move. DDL only; nothing reads or writes it yet.
-- Down path: DROP TABLE `conversation_turn_parts` (nothing else references it; coding_messages is untouched).
CREATE TABLE IF NOT EXISTS `conversation_turn_parts` (`id` text PRIMARY KEY NOT NULL, `turn_id` text NOT NULL REFERENCES `conversation_turns`(`id`) ON DELETE cascade, `message_id` text NOT NULL, `seq` integer NOT NULL, `role` text NOT NULL, `parts` text NOT NULL, `message_created_at` text NOT NULL, `source_hlc` text NOT NULL, `hlc` text NOT NULL);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `conversation_turn_parts_message_idx` ON `conversation_turn_parts` (`message_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `conversation_turn_parts_turn_idx` ON `conversation_turn_parts` (`turn_id`,`seq`);
