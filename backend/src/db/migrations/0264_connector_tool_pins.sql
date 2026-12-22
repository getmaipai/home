CREATE TABLE `mcp_connectors` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `config` text NOT NULL,
  `enabled` integer DEFAULT true NOT NULL,
  `pins` text DEFAULT '{}' NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
