-- Every existing account (including the demo accounts with password123)
-- must choose a new password at its next sign-in.
ALTER TABLE "User" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "User" ADD COLUMN "passwordChangedAt" TIMESTAMP(3);
