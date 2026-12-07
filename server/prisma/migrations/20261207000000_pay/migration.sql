-- Pay: hourly wages (with history, so a raise never rewrites past earnings) and
-- paid holidays. Overtime and holiday hours are paid at time and a half.
CREATE TABLE "WageRate" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workerId" TEXT NOT NULL,
    "cents" INTEGER NOT NULL,
    "effectiveFrom" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WageRate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "WageRate_workerId_effectiveFrom_key" ON "WageRate"("workerId", "effectiveFrom");
CREATE INDEX "WageRate_organizationId_idx" ON "WageRate"("organizationId");
ALTER TABLE "WageRate" ADD CONSTRAINT "WageRate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WageRate" ADD CONSTRAINT "WageRate_workerId_fkey" FOREIGN KEY ("workerId") REFERENCES "Worker"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Like every table: RLS on with no policies, so Supabase's REST API can't read it (see init migration).
ALTER TABLE "WageRate" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "Holiday" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    CONSTRAINT "Holiday_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Holiday_organizationId_date_key" ON "Holiday"("organizationId", "date");
ALTER TABLE "Holiday" ADD CONSTRAINT "Holiday_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Holiday" ENABLE ROW LEVEL SECURITY;

-- Every existing business starts with the US federal holidays for 2026 and 2027 (editable).
INSERT INTO "Holiday" ("id", "organizationId", "date", "name")
SELECT gen_random_uuid()::text, o."id", h.d, h.n
FROM "Organization" o
CROSS JOIN (VALUES
  ('2026-01-01', 'New Year''s Day'),
  ('2026-01-19', 'Martin Luther King Jr. Day'),
  ('2026-02-16', 'Presidents'' Day'),
  ('2026-05-25', 'Memorial Day'),
  ('2026-06-19', 'Juneteenth'),
  ('2026-07-04', 'Independence Day'),
  ('2026-09-07', 'Labor Day'),
  ('2026-10-12', 'Columbus Day'),
  ('2026-11-11', 'Veterans Day'),
  ('2026-11-26', 'Thanksgiving Day'),
  ('2026-12-25', 'Christmas Day'),
  ('2027-01-01', 'New Year''s Day'),
  ('2027-01-18', 'Martin Luther King Jr. Day'),
  ('2027-02-15', 'Presidents'' Day'),
  ('2027-05-31', 'Memorial Day'),
  ('2027-06-19', 'Juneteenth'),
  ('2027-07-04', 'Independence Day'),
  ('2027-09-06', 'Labor Day'),
  ('2027-10-11', 'Columbus Day'),
  ('2027-11-11', 'Veterans Day'),
  ('2027-11-25', 'Thanksgiving Day'),
  ('2027-12-25', 'Christmas Day')
) AS h(d, n);
