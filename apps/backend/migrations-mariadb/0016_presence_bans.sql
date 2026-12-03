CREATE TABLE presence_bans (
  wplace_user_id bigint PRIMARY KEY NOT NULL,
  display_name longtext NOT NULL,
  banned_at_ms bigint NOT NULL,
  browsers longtext NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;
