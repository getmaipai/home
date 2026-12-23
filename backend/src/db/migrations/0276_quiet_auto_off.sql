ALTER TABLE `memory_judge_forgets` ADD `saved_at` text;--> statement-breakpoint
ALTER TABLE `memory_judge_forgets` ADD `kind` text DEFAULT 'forget' NOT NULL;
