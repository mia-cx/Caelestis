ALTER TABLE "access_tokens" DROP CONSTRAINT IF EXISTS "access_tokens_team_check";
ALTER TABLE "access_tokens" DROP COLUMN IF EXISTS "team";
