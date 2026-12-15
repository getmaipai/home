CREATE TABLE `robot_addressed_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`at` text NOT NULL,
	`step` text NOT NULL,
	`reason` text NOT NULL,
	`cues` text NOT NULL,
	`judged` integer NOT NULL,
	`judge_style` text,
	`judge_could_be` text,
	`judge_name_use` text,
	`decision_ms` integer NOT NULL,
	`follow_up_ms` integer NOT NULL,
	`label` text,
	`label_at` text,
	`tuned` integer DEFAULT true NOT NULL,
	`provenance` text NOT NULL,
	`hlc` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `robot_addressed_decisions_device_idx` ON `robot_addressed_decisions` (`device_id`,`at`);