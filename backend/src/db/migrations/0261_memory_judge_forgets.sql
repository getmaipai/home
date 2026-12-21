CREATE TABLE `memory_judge_forgets` (
  `id` text PRIMARY KEY NOT NULL,
  `person_id` text NOT NULL REFERENCES `people`(`id`) ON DELETE CASCADE,
  `forgotten_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `memory_judge_forgets_person_time` ON `memory_judge_forgets` (`person_id`,`forgotten_at`);
