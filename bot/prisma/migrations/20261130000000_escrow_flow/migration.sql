-- CreateEnum
CREATE TYPE "DebateStatus" AS ENUM ('draft', 'open', 'accepted', 'live', 'expired', 'cancelled', 'resolved');

-- AlterTable
ALTER TABLE "Cast"
  ADD COLUMN "completed" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Debate"
  ALTER COLUMN "opponentFid" DROP NOT NULL,
  ADD COLUMN "betAmount" TEXT,
  ADD COLUMN "escrowTxHash" TEXT,
  ADD COLUMN "opponentHandle" TEXT,
  ADD COLUMN "user1Decision" BOOLEAN;

-- Convert status column from TEXT to DebateStatus enum safely
ALTER TABLE "Debate" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Debate" ALTER COLUMN "status" TYPE "DebateStatus" USING ("status"::"DebateStatus");
ALTER TABLE "Debate" ALTER COLUMN "status" SET DEFAULT 'draft';

-- CreateIndex
CREATE UNIQUE INDEX "Debate_marketId_key" ON "Debate"("marketId");
