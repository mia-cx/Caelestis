CREATE TABLE `legacy_paint` (
	`template_id` text NOT NULL,
	`grid` integer NOT NULL,
	`resolution` integer NOT NULL,
	`bucket_start_s` integer NOT NULL,
	`wplace_user_id` integer NOT NULL,
	`placed` integer NOT NULL,
	`correct` integer NOT NULL,
	`repairs` integer NOT NULL,
	PRIMARY KEY(`template_id`, `grid`, `resolution`, `bucket_start_s`, `wplace_user_id`)
);
--> statement-breakpoint
CREATE INDEX `legacy_paint_fold_idx` ON `legacy_paint` (`resolution`,`bucket_start_s`) WHERE "legacy_paint"."grid" = 0;--> statement-breakpoint
CREATE INDEX `painter_buckets_fold_idx` ON `painter_telemetry_buckets` (`resolution`,`bucket_start_s`);
--> statement-breakpoint
-- Run once on upgrade and again at the end of a pre-upgrade restore.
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
-- A cumulative template bucket superseded finer rows only on grids wide enough
-- to include it. Preserve each grid's answer before subtracting timed painters.
grids(grid) AS (VALUES (60), (300), (900), (3600), (21600)),
templates_by_time AS (
  SELECT grid, t.*, MAX(bucket_start_s + resolution) OVER (
    PARTITION BY grid, template_id ORDER BY bucket_start_s, resolution DESC
    ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
  ) AS covered_until
  FROM telemetry_buckets AS t JOIN grids ON resolution <= grid
),
painters_by_time AS (
  SELECT template_id, resolution, bucket_start_s,
    SUM(placed) AS placed, SUM(correct) AS correct, SUM(repairs) AS repairs
  FROM painter_telemetry_buckets WHERE placed > 0
  GROUP BY template_id, resolution, bucket_start_s
),
pace AS (
  SELECT grid, template_id, resolution, bucket_start_s, placed, correct, repairs
  FROM templates_by_time WHERE covered_until IS NULL OR bucket_start_s >= covered_until
  UNION ALL
  SELECT grid, template_id, resolution, bucket_start_s, -placed, -correct, -repairs
  FROM painters_by_time JOIN grids ON resolution <= grid
),
-- The ladders folded independently. Nested rows share the running end of the
-- widest overlapping window. Keep the template tier even if a painter is coarser.
windows AS (
  SELECT pace.*, MAX(bucket_start_s + resolution) OVER (
    PARTITION BY grid, template_id ORDER BY bucket_start_s
  ) AS until_s FROM pace
),
overlap_counts AS (
  SELECT template_id, grid, MAX(CASE WHEN placed > 0 THEN resolution END) AS resolution,
    MIN(CASE WHEN placed > 0 THEN bucket_start_s END) AS bucket_start_s,
    SUM(placed) AS placed, SUM(correct) AS correct, SUM(repairs) AS repairs,
    SUM(CASE WHEN resolution = grid THEN placed ELSE 0 END) AS exact_placed,
    SUM(CASE WHEN resolution = grid THEN correct ELSE 0 END) AS exact_correct,
    SUM(CASE WHEN resolution = grid THEN repairs ELSE 0 END) AS exact_repairs
  FROM windows GROUP BY template_id, grid, until_s
),
differences AS (
  SELECT template_id, 86400 AS grid, 86400 AS resolution, day_s AS bucket_start_s, wplace_user_id,
    SUM(placed) AS placed, SUM(correct) AS correct, SUM(repairs) AS repairs
  FROM days GROUP BY template_id, day_s, wplace_user_id
  UNION ALL
  SELECT template_id, grid, resolution, bucket_start_s, -1, placed, correct, repairs
  FROM overlap_counts
  UNION ALL
  -- Exact reads omit finer painters until the fold. Supply their overlap only
  -- until then, in addition to the permanent residual for the template tier.
  SELECT template_id, 0, resolution, bucket_start_s, -1,
    exact_placed - CASE WHEN placed > 0 THEN placed ELSE 0 END,
    exact_correct - CASE WHEN correct > 0 THEN correct ELSE 0 END,
    exact_repairs - CASE WHEN repairs > 0 THEN repairs ELSE 0 END
  FROM overlap_counts WHERE resolution = grid
)
SELECT template_id, grid, resolution, bucket_start_s, wplace_user_id,
  CASE WHEN placed > 0 THEN placed ELSE 0 END AS placed,
  CASE WHEN correct > 0 THEN correct ELSE 0 END AS correct,
  CASE WHEN repairs > 0 THEN repairs ELSE 0 END AS repairs
FROM differences WHERE placed > 0 OR correct > 0 OR repairs > 0;
--> statement-breakpoint
INSERT INTO legacy_paint SELECT * FROM unbucketed_paint;
--> statement-breakpoint
CREATE VIEW paint_history AS
SELECT template_id, NULL AS grid, resolution, bucket_start_s, wplace_user_id, placed, correct, repairs
FROM painter_telemetry_buckets
UNION ALL SELECT * FROM legacy_paint;
