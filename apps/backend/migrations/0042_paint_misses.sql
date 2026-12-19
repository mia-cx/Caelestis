CREATE TABLE `paint_misses` (
	`event_id` text NOT NULL,
	`template_id` text NOT NULL,
	`wplace_user_id` integer NOT NULL,
	`occurred_at_s` integer NOT NULL,
	`painter_resolution` integer NOT NULL,
	`pixels` text NOT NULL,
	PRIMARY KEY(`event_id`, `template_id`),
	FOREIGN KEY (`template_id`) REFERENCES `templates`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `paint_misses_template_idx` ON `paint_misses` (`template_id`);