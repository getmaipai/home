ALTER TABLE `conversations` ADD `helper` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `conversations_helper_one_idx` ON `conversations` (`person_id`) WHERE helper = 1;
