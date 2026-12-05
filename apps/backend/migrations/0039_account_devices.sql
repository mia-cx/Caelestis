CREATE TABLE `account_devices` (
	`wplace_user_id` integer NOT NULL,
	`browser_hash` text NOT NULL,
	`ip_hash` text NOT NULL,
	`display_name` text NOT NULL,
	`user_agent` text,
	`accept_language` text,
	`sec_ch_ua` text,
	`sec_ch_ua_platform` text,
	`sec_ch_ua_mobile` text,
	`first_seen_ms` integer NOT NULL,
	`last_seen_ms` integer NOT NULL,
	`connections` integer NOT NULL,
	PRIMARY KEY(`wplace_user_id`, `browser_hash`, `ip_hash`)
);
--> statement-breakpoint
CREATE INDEX `account_devices_last_seen_idx` ON `account_devices` (`last_seen_ms`);--> statement-breakpoint
CREATE TABLE `server_secrets` (
	`name` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
