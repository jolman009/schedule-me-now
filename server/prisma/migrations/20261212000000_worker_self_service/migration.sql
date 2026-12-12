-- Worker self-service from the Stratos Workforce app: time-off requests, in-app alerts and
-- a couple of profile fields. Existing time off was entered by admins, so it stays APPROVED
-- and keeps blocking scheduling exactly as before.
ALTER TABLE "TimeOff" ADD COLUMN "organizationId" TEXT;
UPDATE "TimeOff" t SET "organizationId" = w."organizationId" FROM "Worker" w WHERE w."id" = t."workerId";
ALTER TABLE "TimeOff" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "TimeOff" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'APPROVED';
ALTER TABLE "TimeOff" ADD COLUMN "type" TEXT NOT NULL DEFAULT 'OTHER';
ALTER TABLE "TimeOff" ADD COLUMN "startDate" TEXT;
ALTER TABLE "TimeOff" ADD COLUMN "endDate" TEXT;
ALTER TABLE "TimeOff" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'ADMIN';
ALTER TABLE "TimeOff" ADD COLUMN "decisionNote" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TimeOff" ADD COLUMN "decidedAt" TIMESTAMP(3);
ALTER TABLE "TimeOff" ADD COLUMN "decidedByEmail" TEXT;
ALTER TABLE "TimeOff" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "TimeOff" ADD CONSTRAINT "TimeOff_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "TimeOff_organizationId_status_idx" ON "TimeOff"("organizationId", "status");
CREATE INDEX "TimeOff_workerId_idx" ON "TimeOff"("workerId");

-- Whether new in-app alerts count as unread for this worker (the app's Notifications switch).
ALTER TABLE "Worker" ADD COLUMN "appAlertsEnabled" BOOLEAN NOT NULL DEFAULT true;

-- The worker app's inbox: shift changes, open shifts and time-off decisions.
CREATE TABLE "Alert" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workerId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "shiftId" TEXT,
    "timeOffId" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Alert_workerId_createdAt_idx" ON "Alert"("workerId", "createdAt");
CREATE INDEX "Alert_organizationId_idx" ON "Alert"("organizationId");
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_workerId_fkey" FOREIGN KEY ("workerId") REFERENCES "Worker"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Like every table: RLS on with no policies, so Supabase's REST API can't read it.
ALTER TABLE "Alert" ENABLE ROW LEVEL SECURITY;
