-- CreateTable
CREATE TABLE "RoleFeedback" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "caseId" INTEGER NOT NULL,
    "claimId" INTEGER NOT NULL,
    "turn" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RoleFeedback_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "Case" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RoleFeedback_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "RoleFeedback_caseId_claimId_turn_key" ON "RoleFeedback"("caseId", "claimId", "turn");

-- CreateIndex
CREATE INDEX "RoleFeedback_role_task_category_idx" ON "RoleFeedback"("role", "task", "category");

-- CreateIndex
CREATE INDEX "RoleFeedback_caseId_idx" ON "RoleFeedback"("caseId");

-- CreateIndex
CREATE INDEX "RoleFeedback_claimId_idx" ON "RoleFeedback"("claimId");
