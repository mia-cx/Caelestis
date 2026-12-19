CREATE TABLE `legacy_paint` (
	`template_id` text NOT NULL,
	`resolution` integer NOT NULL,
	`bucket_start_s` integer NOT NULL,
	`wplace_user_id` integer NOT NULL,
	`placed` integer NOT NULL,
	`correct` integer NOT NULL,
	`repairs` integer NOT NULL,
	PRIMARY KEY(`template_id`, `resolution`, `bucket_start_s`, `wplace_user_id`)
);
--> statement-breakpoint
CREATE INDEX `painter_buckets_fold_idx` ON `painter_telemetry_buckets` (`resolution`,`bucket_start_s`);
--> statement-breakpoint
-- Run once on upgrade and once at the end of a pre-upgrade archive restore. Only the
-- difference survives, so a later report on a partially covered day always adds credit.
CREATE VIEW unbucketed_paint AS
WITH days AS (
  SELECT template_id, wplace_user_id, day_s,
    MAX(placed) AS placed, MAX(correct) AS correct, MAX(repairs) AS repairs
  FROM contributions WHERE placed > 0
  GROUP BY template_id, wplace_user_id, day_s
  UNION ALL
  SELECT template_id, wplace_user_id, bucket_start_s - bucket_start_s % 86400,
    -SUM(placed), -SUM(correct), -SUM(repairs)
  FROM painter_telemetry_buckets
  GROUP BY template_id, wplace_user_id, bucket_start_s - bucket_start_s % 86400
),
-- A pre-upgrade template flush replaced cumulative totals. An overlapping finer
-- row was already covered by its parent. Only painter rows are additive across tiers.
templates_by_time AS (
  SELECT telemetry_buckets.*, MAX(bucket_start_s + resolution) OVER (
    PARTITION BY template_id ORDER BY bucket_start_s, resolution DESC
    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
  ) AS covered_until FROM telemetry_buckets
),
-- The two ladders could have folded at different times. Compare both sums over the
-- widest overlapping window. Tiers nest, so the running end identifies that window.
pace AS (
  SELECT template_id, resolution, bucket_start_s, placed, correct, repairs FROM templates_by_time
  WHERE covered_until IS NULL OR bucket_start_s >= covered_until
  UNION ALL
  SELECT template_id, resolution, bucket_start_s, -placed, -correct, -repairs
  FROM painter_telemetry_buckets
),
windows AS (
  SELECT pace.*, MAX(bucket_start_s + resolution) OVER (
    PARTITION BY template_id ORDER BY bucket_start_s
  ) AS until_s FROM pace
),
differences AS (
  SELECT template_id, 86400 AS resolution, day_s AS bucket_start_s, wplace_user_id,
    SUM(placed) AS placed, SUM(correct) AS correct, SUM(repairs) AS repairs
  FROM days GROUP BY template_id, day_s, wplace_user_id
  UNION ALL
  SELECT template_id, MAX(resolution), MIN(bucket_start_s), -1,
    SUM(placed), SUM(correct), SUM(repairs)
  FROM windows GROUP BY template_id, until_s
)
SELECT template_id, resolution, bucket_start_s, wplace_user_id,
  CASE WHEN placed > 0 THEN placed ELSE 0 END AS placed,
  CASE WHEN correct > 0 THEN correct ELSE 0 END AS correct,
  CASE WHEN repairs > 0 THEN repairs ELSE 0 END AS repairs
FROM differences WHERE placed > 0 OR correct > 0 OR repairs > 0;
--> statement-breakpoint
INSERT INTO legacy_paint SELECT * FROM unbucketed_paint;
--> statement-breakpoint
CREATE VIEW paint_history AS
SELECT template_id, resolution, bucket_start_s, wplace_user_id, placed, correct, repairs
FROM painter_telemetry_buckets
UNION ALL SELECT * FROM legacy_paint;
