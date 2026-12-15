-- Admins can fix clock punches: remember who last fixed a session and why, and link alerts to the session.
ALTER TABLE "TimePunch" ADD COLUMN "editedAt" TIMESTAMP(3);
ALTER TABLE "TimePunch" ADD COLUMN "editedByName" TEXT;
ALTER TABLE "TimePunch" ADD COLUMN "editReason" TEXT;
ALTER TABLE "Alert" ADD COLUMN "punchId" TEXT;
