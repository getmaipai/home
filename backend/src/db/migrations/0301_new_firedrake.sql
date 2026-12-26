CREATE TABLE `coding_projects` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`computer_id` text,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`path` text NOT NULL,
	`remote_url` text,
	`default_branch` text NOT NULL,
	`created_at` text NOT NULL,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`computer_id`) REFERENCES `coding_computers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `coding_projects_person_path_idx` ON `coding_projects` (`person_id`,`path`);--> statement-breakpoint
CREATE INDEX `coding_projects_person_idx` ON `coding_projects` (`person_id`);--> statement-breakpoint
CREATE TABLE `coding_worktrees` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`person_id` text NOT NULL,
	`session_id` text,
	`branch` text NOT NULL,
	`base_branch` text NOT NULL,
	`state` text NOT NULL,
	`checkpoints` text DEFAULT '[]' NOT NULL,
	`pushed_at` text,
	`created_at` text NOT NULL,
	`finished_at` text,
	`removed_at` text,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `coding_projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `coding_worktrees_project_idx` ON `coding_worktrees` (`project_id`);--> statement-breakpoint
CREATE INDEX `coding_worktrees_session_idx` ON `coding_worktrees` (`session_id`);