CREATE TABLE "gift_events" (
  "key" TEXT NOT NULL PRIMARY KEY,
  "enabled" BOOLEAN NOT NULL DEFAULT false
);
INSERT INTO "gift_events" ("key") VALUES ('gift-2027');

CREATE TABLE "gift_training_players" (
  "id" SERIAL PRIMARY KEY,
  "user_id" TEXT NOT NULL,
  "state" JSONB NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "score" INTEGER,
  "scored_at" TIMESTAMPTZ(3),
  CONSTRAINT "gift_training_players_user_id_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "gift_training_players_user_id_key" ON "gift_training_players"("user_id");
CREATE INDEX "gift_training_players_score_scored_at_id_idx"
  ON "gift_training_players"("score" DESC, "scored_at", "id");
