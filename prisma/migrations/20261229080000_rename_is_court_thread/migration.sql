-- Rename isCouncilThread to isCourtThread as part of the merge-verdict rebrand.
ALTER TABLE "Claim" RENAME COLUMN "isCouncilThread" TO "isCourtThread";
