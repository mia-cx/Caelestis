CREATE TABLE paint_cutover (
  id bigint PRIMARY KEY CHECK (id = 1),
  since_s bigint NOT NULL CHECK (since_s >= 0 AND since_s % 86400 = 0)
);

CREATE TABLE paint_rescores (
  claim_id text NOT NULL,
  event_id text NOT NULL,
  template_id text NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  wplace_user_id bigint NOT NULL,
  reported_with_token text NOT NULL,
  occurred_at_s bigint NOT NULL,
  resolution bigint NOT NULL,
  added bigint NOT NULL,
  corrected bigint NOT NULL,
  PRIMARY KEY (claim_id, event_id)
);
CREATE INDEX paint_rescores_event_idx ON paint_rescores (event_id);
CREATE INDEX painter_buckets_fold_idx ON painter_telemetry_buckets (resolution, bucket_start_s);
-- Older clients accepted dates through 2099. Remove projections beyond the 30-second
-- counter grace, keeping the original applied_events for audit and deduplication.
DELETE FROM contributions WHERE day_s > CAST(FLOOR(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)) AS bigint) + 30;
DELETE FROM telemetry_buckets WHERE bucket_start_s > CAST(FLOOR(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)) AS bigint) + 30;
DELETE FROM painter_telemetry_buckets WHERE bucket_start_s > CAST(FLOOR(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)) AS bigint) + 30;
DELETE FROM paint_misses WHERE occurred_at_s > CAST(FLOOR(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)) AS bigint) + 30;
-- Re-evaluate the UTC boundary after the last append of an old archive.
CREATE VIEW historical_paint_end AS
SELECT CASE WHEN MAX(at_s) IS NULL THEN 0
  ELSE (MAX(CASE WHEN at_s > CAST(FLOOR(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)) AS bigint) THEN at_s ELSE CAST(FLOOR(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP)) AS bigint) END) / 86400 + 1) * 86400
  END AS since_s
FROM (
  SELECT MAX(day_s) AS at_s FROM contributions
  UNION ALL SELECT MAX(bucket_start_s) FROM telemetry_buckets
  UNION ALL SELECT MAX(bucket_start_s) FROM painter_telemetry_buckets
  UNION ALL SELECT MAX(occurred_at_s) FROM paint_misses
) AS history;
INSERT INTO paint_cutover (id, since_s) SELECT 1, since_s FROM historical_paint_end;
