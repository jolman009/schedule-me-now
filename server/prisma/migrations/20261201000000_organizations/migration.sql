-- Multi-business support: every record now belongs to an Organization.
-- Existing data (from before this migration) becomes ONE organization, so nothing is lost.
-- Written by hand so it works on a database that already has rows:
--   1) create Organization  2) add columns as nullable  3) backfill  4) make them required.

-- 1) Organizations ----------------------------------------------------------
CREATE TABLE "Organization" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'America/Chicago',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);
-- Same lockdown as every other table: no access through Supabase's public REST API.
ALTER TABLE "Organization" ENABLE ROW LEVEL SECURITY;

-- The pre-existing business (only if there is any existing data to own).
INSERT INTO "Organization" ("id", "name", "timezone", "updatedAt")
SELECT 'org_original', 'My Business', 'America/Chicago', CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "User") OR EXISTS (SELECT 1 FROM "Worker")
   OR EXISTS (SELECT 1 FROM "ShiftTemplate") OR EXISTS (SELECT 1 FROM "Shift")
   OR EXISTS (SELECT 1 FROM "Setting") OR EXISTS (SELECT 1 FROM "AuditLog")
   OR EXISTS (SELECT 1 FROM "Notification");

-- 2) New columns, nullable for now ---------------------------------------------
ALTER TABLE "User" ADD COLUMN "organizationId" TEXT,
  ADD COLUMN "authUserId" TEXT,
  ADD COLUMN "isOwner" BOOLEAN NOT NULL DEFAULT false,
  ALTER COLUMN "passwordHash" DROP NOT NULL,
  ALTER COLUMN "mustChangePassword" SET DEFAULT false;
ALTER TABLE "Worker" ADD COLUMN "organizationId" TEXT;
ALTER TABLE "ShiftTemplate" ADD COLUMN "organizationId" TEXT;
ALTER TABLE "Shift" ADD COLUMN "organizationId" TEXT;
ALTER TABLE "Assignment" ADD COLUMN "organizationId" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "organizationId" TEXT;
ALTER TABLE "Notification" ADD COLUMN "organizationId" TEXT;
ALTER TABLE "Setting" ADD COLUMN "organizationId" TEXT;

-- 3) Existing rows belong to the original business ----------------------------
UPDATE "User" SET "organizationId" = 'org_original';
UPDATE "Worker" SET "organizationId" = 'org_original';
UPDATE "ShiftTemplate" SET "organizationId" = 'org_original';
UPDATE "Shift" SET "organizationId" = 'org_original';
UPDATE "Assignment" SET "organizationId" = 'org_original';
UPDATE "AuditLog" SET "organizationId" = 'org_original';
UPDATE "Notification" SET "organizationId" = 'org_original';
UPDATE "Setting" SET "organizationId" = 'org_original';

-- The first real admin (not the demo account) owns the original business.
UPDATE "User" SET "isOwner" = true
WHERE "id" = (
  SELECT "id" FROM "User"
  WHERE "role" = 'SUPERVISOR' AND "email" <> 'supervisor@example.com'
  ORDER BY "createdAt" ASC LIMIT 1
);

-- 4) Now required, with keys and indexes ---------------------------------------
ALTER TABLE "User" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "Worker" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "ShiftTemplate" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "Shift" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "Assignment" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "AuditLog" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "Notification" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "Setting" ALTER COLUMN "organizationId" SET NOT NULL;

ALTER TABLE "Setting" DROP CONSTRAINT "Setting_pkey",
  ADD CONSTRAINT "Setting_pkey" PRIMARY KEY ("organizationId", "key");

DROP INDEX "AuditLog_createdAt_idx";
DROP INDEX "Notification_createdAt_idx";
DROP INDEX "Shift_startUtc_idx";
DROP INDEX "Shift_weekStart_idx";

CREATE INDEX "Assignment_organizationId_idx" ON "Assignment"("organizationId");
CREATE INDEX "AuditLog_organizationId_createdAt_idx" ON "AuditLog"("organizationId", "createdAt");
CREATE INDEX "Notification_organizationId_createdAt_idx" ON "Notification"("organizationId", "createdAt");
CREATE INDEX "Shift_organizationId_startUtc_idx" ON "Shift"("organizationId", "startUtc");
CREATE INDEX "Shift_organizationId_weekStart_idx" ON "Shift"("organizationId", "weekStart");
CREATE INDEX "ShiftTemplate_organizationId_idx" ON "ShiftTemplate"("organizationId");
CREATE UNIQUE INDEX "User_authUserId_key" ON "User"("authUserId");
CREATE INDEX "User_organizationId_idx" ON "User"("organizationId");
CREATE INDEX "Worker_organizationId_idx" ON "Worker"("organizationId");

ALTER TABLE "User" ADD CONSTRAINT "User_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Worker" ADD CONSTRAINT "Worker_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ShiftTemplate" ADD CONSTRAINT "ShiftTemplate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Shift" ADD CONSTRAINT "Shift_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Setting" ADD CONSTRAINT "Setting_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
