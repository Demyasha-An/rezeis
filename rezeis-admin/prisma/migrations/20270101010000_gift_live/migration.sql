ALTER TABLE "gift_events"
  ADD COLUMN "live_at" TIMESTAMPTZ(3),
  ADD COLUMN "drawn_at" TIMESTAMPTZ(3);

CREATE TABLE "gift_live_players" (
  "id" SERIAL PRIMARY KEY,
  "user_id" TEXT NOT NULL UNIQUE REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "state" JSONB NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "score" INTEGER,
  "scored_at" TIMESTAMPTZ(3),
  "ref_code" TEXT NOT NULL UNIQUE,
  "inviter_id" INTEGER REFERENCES "gift_live_players"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "referred_at" TIMESTAMPTZ(3),
  CHECK ("inviter_id" IS DISTINCT FROM "id")
);
CREATE INDEX "gift_live_players_inviter_id_idx" ON "gift_live_players"("inviter_id");
CREATE INDEX "gift_live_players_score_scored_at_id_idx"
  ON "gift_live_players"("score" DESC, "scored_at", "id");

CREATE TABLE "gift_day_claims" (
  "id" SERIAL PRIMARY KEY,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "date" TEXT NOT NULL,
  "days" INTEGER NOT NULL CHECK ("days" = 3),
  "subscription_id" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "approved_at" TIMESTAMPTZ(3),
  "approved_by" TEXT,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("user_id", "date")
);
CREATE INDEX "gift_day_claims_status_id_idx" ON "gift_day_claims"("status", "id");

CREATE TABLE "gift_prizes" (
  "id" SERIAL PRIMARY KEY,
  "user_id" TEXT NOT NULL UNIQUE REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "place" INTEGER NOT NULL UNIQUE,
  "prize_id" TEXT NOT NULL,
  "code" TEXT NOT NULL UNIQUE
);
