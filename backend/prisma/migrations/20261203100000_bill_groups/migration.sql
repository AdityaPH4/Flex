-- AlterTable
ALTER TABLE "BenefitTransaction" ADD COLUMN     "groupId" TEXT;

-- CreateTable
CREATE TABLE "BillGroup" (
    "id" TEXT NOT NULL,
    "outletName" TEXT NOT NULL,
    "billNo" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "joinToken" TEXT NOT NULL,
    "expectedPayers" INTEGER,
    "hostId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillGroup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BillGroup_joinToken_key" ON "BillGroup"("joinToken");

-- CreateIndex
CREATE INDEX "BillGroup_outletName_billNo_idx" ON "BillGroup"("outletName", "billNo");

-- CreateIndex
CREATE INDEX "BillGroup_updatedAt_idx" ON "BillGroup"("updatedAt");

-- CreateIndex
CREATE INDEX "BenefitTransaction_groupId_idx" ON "BenefitTransaction"("groupId");

-- AddForeignKey
ALTER TABLE "BenefitTransaction" ADD CONSTRAINT "BenefitTransaction_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "BillGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillGroup" ADD CONSTRAINT "BillGroup_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

