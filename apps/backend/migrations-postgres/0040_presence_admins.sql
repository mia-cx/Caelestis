CREATE TABLE "presence_admins" (
  "wplace_user_id" bigint PRIMARY KEY NOT NULL,
  "display_name" text NOT NULL,
  "trusted_at_ms" bigint NOT NULL
);
