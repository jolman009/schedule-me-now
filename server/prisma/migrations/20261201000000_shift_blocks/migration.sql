-- Custom shift blocks: optional positions, headcount and unpaid breaks.
-- Additive only: existing templates/shifts get headcount 1 and no break,
-- so the original 24/7 site behaves exactly as before. Coverage hours live
-- in the "Setting" table (key "coverageHours"); no row means 24/7.
CREATE TABLE "Position" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#cbd5e1',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Position_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Position_name_key" ON "Position"("name");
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
