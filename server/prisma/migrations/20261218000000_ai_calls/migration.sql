-- AI help (opt-in per business): a log of every Claude API call, kept 30 days.
CREATE TABLE "AiCall" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "versionKey" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheReadTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0,
    "costMicros" INTEGER NOT NULL DEFAULT 0,
    "prompt" TEXT NOT NULL,
    "answer" TEXT NOT NULL DEFAULT '',
    "error" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiCall_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiCall_organizationId_createdAt_idx" ON "AiCall"("organizationId", "createdAt");
CREATE INDEX "AiCall_organizationId_entityType_entityId_idx" ON "AiCall"("organizationId", "entityType", "entityId");

ALTER TABLE "AiCall" ADD CONSTRAINT "AiCall_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Like every table: no access through Supabase's Data API; only the server (as postgres) reads it.
ALTER TABLE "AiCall" ENABLE ROW LEVEL SECURITY;
