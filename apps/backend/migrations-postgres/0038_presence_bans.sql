CREATE TABLE "presence_bans" (
  "wplace_user_id" bigint PRIMARY KEY NOT NULL,
  "display_name" text NOT NULL,
  "banned_at_ms" bigint NOT NULL,
  "browsers" text NOT NULL
);
