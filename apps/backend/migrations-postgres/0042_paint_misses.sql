CREATE TABLE "paint_misses" (
  "event_id" text NOT NULL,
  "template_id" text NOT NULL,
  "wplace_user_id" bigint NOT NULL,
  "occurred_at_s" bigint NOT NULL,
  "painter_resolution" bigint NOT NULL,
  "pixels" text NOT NULL,
  PRIMARY KEY("event_id", "template_id")
);
ALTER TABLE "paint_misses" ADD FOREIGN KEY ("template_id") REFERENCES "templates"("id") ON UPDATE no action ON DELETE cascade;
CREATE INDEX "paint_misses_template_idx" ON "paint_misses" ("template_id");
