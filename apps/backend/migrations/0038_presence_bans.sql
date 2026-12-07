CREATE TABLE `presence_bans` (
	`wplace_user_id` integer PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL,
	`banned_at_ms` integer NOT NULL,
	`browsers` text NOT NULL
);
