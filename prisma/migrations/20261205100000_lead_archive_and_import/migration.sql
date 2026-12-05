-- Archiving takes a lead off the working lists without losing its history,
-- and imported leads remember which list they came from and in what order.
-- All three are nullable, so existing rows are untouched.
ALTER TABLE "Lead" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "Lead" ADD COLUMN "importBatch" TEXT;
ALTER TABLE "Lead" ADD COLUMN "importRank" INTEGER;

CREATE INDEX "Lead_archivedAt_idx" ON "Lead"("archivedAt");
CREATE INDEX "Lead_importBatch_importRank_idx" ON "Lead"("importBatch", "importRank");
