-- CreateTable
CREATE TABLE "ReconRun" (
    "id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "toDay" DATE,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "by" TEXT,
    "error" TEXT,
    "orders" INTEGER,
    "stores" TEXT,
    "summary" JSONB,
    "result" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ReconRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReconRun_day_startedAt_idx" ON "ReconRun"("day", "startedAt");
