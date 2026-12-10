CREATE TABLE `presence_admins` (
	`wplace_user_id` integer PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`trusted_at_ms` integer NOT NULL
);
