-- Each business chooses the day its schedule week starts on (ISO weekday, 1 = Monday … 7 = Sunday).
ALTER TABLE "Organization" ADD COLUMN "weekStartsOn" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_weekStartsOn_check" CHECK ("weekStartsOn" BETWEEN 1 AND 7);
