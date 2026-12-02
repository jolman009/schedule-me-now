-- Custom shift blocks: optional positions (per business), headcount and unpaid breaks.
-- Additive only: existing templates/shifts get headcount 1 and no break, so
-- existing businesses behave exactly as before. Coverage hours live in the
-- per-business "Setting" table (key "coverageHours"); no row means 24/7.
CREATE TABLE "Position" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#cbd5e1',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Position_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Position_organizationId_name_key" ON "Position"("organizationId", "name");
ALTER TABLE "Position" ADD CONSTRAINT "Position_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Like every table: RLS on with no policies, so Supabase's REST API can't read it (see init migration).
ALTER TABLE "Position" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "ShiftTemplate" ADD COLUMN "positionId" TEXT;
ALTER TABLE "ShiftTemplate" ADD COLUMN "headcount" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "ShiftTemplate" ADD COLUMN "breakMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ShiftTemplate" ADD CONSTRAINT "ShiftTemplate_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Shift" ADD COLUMN "positionId" TEXT;
ALTER TABLE "Shift" ADD COLUMN "headcount" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Shift" ADD COLUMN "breakMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Shift" ADD CONSTRAINT "Shift_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE SET NULL ON UPDATE CASCADE;
