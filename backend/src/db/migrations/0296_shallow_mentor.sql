CREATE TABLE `robot_password_reveals` (
	`id` text PRIMARY KEY NOT NULL,
	`device_id` text NOT NULL,
	`actor_role` text NOT NULL,
	`at` text NOT NULL
);
