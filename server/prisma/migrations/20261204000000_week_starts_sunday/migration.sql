-- Sunday is now the default first day of the week (the usual US calendar week).
ALTER TABLE "Organization" ALTER COLUMN "weekStartsOn" SET DEFAULT 7;
-- Existing businesses were all created on the old Monday default (week start was added
-- the day before this migration), so move them to Sunday too. A business that picked a
-- different day keeps it. Admins can change it any time; existing shifts are not moved.
UPDATE "Organization" SET "weekStartsOn" = 7 WHERE "weekStartsOn" = 1;
