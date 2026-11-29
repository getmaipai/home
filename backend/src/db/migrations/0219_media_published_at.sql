ALTER TABLE `media_items` ADD `published_at` text GENERATED ALWAYS AS (COALESCE(json_extract(external, '$.published_at'), added_at)) VIRTUAL;--> statement-breakpoint
CREATE INDEX `media_items_source_pub_idx` ON `media_items` (`source_id`,`published_at`,`id`);--> statement-breakpoint
CREATE INDEX `media_items_kind_pub_idx` ON `media_items` (`kind`,`published_at`,`id`);