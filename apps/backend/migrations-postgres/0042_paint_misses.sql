CREATE TABLE "paint_misses" (
  "template_id" text NOT NULL,
  "event_id" text NOT NULL,
  "part" bigint NOT NULL,
  "version_id" text NOT NULL,
  "wplace_user_id" bigint NOT NULL,
  "reported_with_token" text NOT NULL,
  "occurred_at_s" bigint NOT NULL,
  "painter_resolution" bigint NOT NULL,
  "pixels" text NOT NULL,
  "claim_id" text,
  PRIMARY KEY("template_id", "event_id", "part")
);
ALTER TABLE "paint_misses" ADD FOREIGN KEY ("template_id") REFERENCES "templates"("id") ON UPDATE no action ON DELETE cascade;
CREATE INDEX "paint_misses_occurred_at_idx" ON "paint_misses" ("occurred_at_s");
