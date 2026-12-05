CREATE TABLE "account_devices" (
	"wplace_user_id" bigint NOT NULL,
	"browser_hash" varchar(64) NOT NULL,
	"ip_hash" varchar(64) NOT NULL,
	"display_name" longtext NOT NULL,
	"user_agent" longtext,
	"accept_language" longtext,
	"sec_ch_ua" longtext,
	"sec_ch_ua_platform" longtext,
	"sec_ch_ua_mobile" longtext,
	"first_seen_ms" bigint NOT NULL,
	"last_seen_ms" bigint NOT NULL,
	"connections" bigint NOT NULL,
	PRIMARY KEY ("wplace_user_id", "browser_hash", "ip_hash")
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;
CREATE INDEX "account_devices_last_seen_idx" ON "account_devices" ("last_seen_ms");
CREATE TABLE "server_secrets" (
	"name" varchar(64) PRIMARY KEY NOT NULL,
	"value" longtext NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_nopad_bin;
