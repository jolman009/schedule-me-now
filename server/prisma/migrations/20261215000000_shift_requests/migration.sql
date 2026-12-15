-- Shift pickups and swaps that workers ask for in the Stratos Workforce app. Each one waits
-- for an admin's decision (a swap first waits for the coworker to accept). Nothing on the
-- schedule changes until an admin approves.
-- CreateTable
CREATE TABLE "ShiftRequest" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "requesterId" TEXT NOT NULL,
    "shiftId" TEXT NOT NULL,
    "assignmentId" TEXT,
    "targetAssignmentId" TEXT,
    "targetWorkerId" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "coworkerRespondedAt" TIMESTAMP(3),
    "decisionNote" TEXT NOT NULL DEFAULT '',
    "decidedAt" TIMESTAMP(3),
    "decidedByEmail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShiftRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ShiftRequest_organizationId_status_idx" ON "ShiftRequest"("organizationId", "status");

-- CreateIndex
CREATE INDEX "ShiftRequest_requesterId_idx" ON "ShiftRequest"("requesterId");

-- CreateIndex
CREATE INDEX "ShiftRequest_targetWorkerId_idx" ON "ShiftRequest"("targetWorkerId");

-- CreateIndex
CREATE INDEX "ShiftRequest_shiftId_idx" ON "ShiftRequest"("shiftId");

-- AddForeignKey
ALTER TABLE "ShiftRequest" ADD CONSTRAINT "ShiftRequest_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftRequest" ADD CONSTRAINT "ShiftRequest_requesterId_fkey" FOREIGN KEY ("requesterId") REFERENCES "Worker"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftRequest" ADD CONSTRAINT "ShiftRequest_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftRequest" ADD CONSTRAINT "ShiftRequest_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftRequest" ADD CONSTRAINT "ShiftRequest_targetAssignmentId_fkey" FOREIGN KEY ("targetAssignmentId") REFERENCES "Assignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftRequest" ADD CONSTRAINT "ShiftRequest_targetWorkerId_fkey" FOREIGN KEY ("targetWorkerId") REFERENCES "Worker"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Like every table: RLS on with no policies, so Supabase's REST API can't read it.
ALTER TABLE "ShiftRequest" ENABLE ROW LEVEL SECURITY;
