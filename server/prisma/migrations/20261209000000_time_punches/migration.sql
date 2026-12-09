-- Time punches from the worker clock-in app (Stratos). A new table only:
-- no existing table, shift or assignment is changed.
CREATE TABLE "TimePunch" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workerId" TEXT NOT NULL,
    "assignmentId" TEXT,
    "type" TEXT NOT NULL,
    "atUtc" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'WORKER_APP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TimePunch_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TimePunch_organizationId_atUtc_idx" ON "TimePunch"("organizationId", "atUtc");
CREATE INDEX "TimePunch_workerId_atUtc_idx" ON "TimePunch"("workerId", "atUtc");
ALTER TABLE "TimePunch" ADD CONSTRAINT "TimePunch_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TimePunch" ADD CONSTRAINT "TimePunch_workerId_fkey" FOREIGN KEY ("workerId") REFERENCES "Worker"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TimePunch" ADD CONSTRAINT "TimePunch_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- Like every table: RLS on with no policies, so Supabase's REST API can't read it (see init migration).
ALTER TABLE "TimePunch" ENABLE ROW LEVEL SECURITY;
