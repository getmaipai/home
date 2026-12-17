PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_biometric_prints` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text,
	`subject_kind` text DEFAULT 'household' NOT NULL,
	`subject_name` text,
	`subject_id` text,
	`modality` text NOT NULL,
	`model_id` text NOT NULL,
	`model_sha256` text NOT NULL,
	`dim` integer NOT NULL,
	`embedding_encrypted` text,
	`captured_by` text,
	`consent_at` text NOT NULL,
	`consented_by_person_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`deleted_at` text,
	`hlc` text NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`consented_by_person_id`) REFERENCES `people`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_biometric_prints`("id", "person_id", "modality", "model_id", "model_sha256", "dim", "embedding_encrypted", "captured_by", "consent_at", "consented_by_person_id", "created_at", "updated_at", "deleted_at", "hlc") SELECT "id", "person_id", "modality", "model_id", "model_sha256", "dim", "embedding_encrypted", "captured_by", "consent_at", "consented_by_person_id", "created_at", "updated_at", "deleted_at", "hlc" FROM `biometric_prints`;--> statement-breakpoint
DROP TABLE `biometric_prints`;--> statement-breakpoint
ALTER TABLE `__new_biometric_prints` RENAME TO `biometric_prints`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `biometric_prints_person_id_idx` ON `biometric_prints` (`person_id`);