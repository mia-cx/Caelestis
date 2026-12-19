CREATE TABLE `paint_cutover` (
	`id` integer PRIMARY KEY NOT NULL,
	`since_s` integer NOT NULL,
	CONSTRAINT "paint_cutover_single_row_check" CHECK("paint_cutover"."id" = 1),
	CONSTRAINT "paint_cutover_day_check" CHECK("paint_cutover"."since_s" >= 0 AND "paint_cutover"."since_s" % 86400 = 0)
);
--> statement-breakpoint
CREATE TABLE `paint_rescores` (
	`claim_id` text NOT NULL,
	`event_id` text NOT NULL,
	`template_id` text NOT NULL,
	`wplace_user_id` integer NOT NULL,
	`reported_with_token` text NOT NULL,
	`occurred_at_s` integer NOT NULL,
	`resolution` integer NOT NULL,
	`added` integer NOT NULL,
	`corrected` integer NOT NULL,
	PRIMARY KEY(`claim_id`, `event_id`),
	FOREIGN KEY (`template_id`) REFERENCES `templates`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `paint_rescores_event_idx` ON `paint_rescores` (`event_id`);--> statement-breakpoint
CREATE INDEX `painter_buckets_fold_idx` ON `painter_telemetry_buckets` (`resolution`,`bucket_start_s`);
--> statement-breakpoint
-- Older clients accepted dates through 2099. Remove projections beyond the 30-second
-- counter grace, keeping the original applied_events for audit and deduplication.
DELETE FROM contributions WHERE day_s > unixepoch() + 30;
--> statement-breakpoint
DELETE FROM telemetry_buckets WHERE bucket_start_s > unixepoch() + 30;
--> statement-breakpoint
DELETE FROM painter_telemetry_buckets WHERE bucket_start_s > unixepoch() + 30;
--> statement-breakpoint
DELETE FROM paint_misses WHERE occurred_at_s > unixepoch() + 30;
--> statement-breakpoint
-- Re-evaluate the UTC boundary after the last append of an old archive.
CREATE VIEW historical_paint_end AS
SELECT CASE WHEN MAX(at_s) IS NULL THEN 0
  ELSE (MAX(CASE WHEN at_s > unixepoch() THEN at_s ELSE unixepoch() END) / 86400 + 1) * 86400
  END AS since_s
FROM (
  SELECT MAX(day_s) AS at_s FROM contributions
  UNION ALL SELECT MAX(bucket_start_s) FROM telemetry_buckets
  UNION ALL SELECT MAX(bucket_start_s) FROM painter_telemetry_buckets
  UNION ALL SELECT MAX(occurred_at_s) FROM paint_misses
) AS history;
--> statement-breakpoint
INSERT INTO paint_cutover (id, since_s) SELECT 1, since_s FROM historical_paint_end;
