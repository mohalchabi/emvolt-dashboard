-- Who gets leads handed out automatically each working day, and how many.
CREATE TABLE "LeadAutoAssign" (
    "staffId" TEXT NOT NULL,
    "dailyCount" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LeadAutoAssign_pkey" PRIMARY KEY ("staffId")
);

ALTER TABLE "LeadAutoAssign" ADD CONSTRAINT "LeadAutoAssign_staffId_fkey"
    FOREIGN KEY ("staffId") REFERENCES "Staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One row per day the handout ran, so it can never run twice on one day.
CREATE TABLE "LeadAutoAssignRun" (
    "day" TIMESTAMP(3) NOT NULL,
    "assigned" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LeadAutoAssignRun_pkey" PRIMARY KEY ("day")
);
