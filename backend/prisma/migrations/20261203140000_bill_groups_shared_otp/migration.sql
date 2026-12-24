-- One bill, one OTP again (without the join / QR parts that were rolled back): every payment on the same
-- outlet + bill number points at one BillGroup, which holds the bill's single code.

-- AlterTable
ALTER TABLE "BenefitTransaction" ADD COLUMN     "groupId" TEXT;

-- CreateTable
CREATE TABLE "BillGroup" (
    "id" TEXT NOT NULL,
    "outletName" TEXT NOT NULL,
    "billNo" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillGroup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BillGroup_outletName_billNo_idx" ON "BillGroup"("outletName", "billNo");

-- CreateIndex
CREATE INDEX "BenefitTransaction_groupId_idx" ON "BenefitTransaction"("groupId");

-- AddForeignKey
ALTER TABLE "BenefitTransaction" ADD CONSTRAINT "BenefitTransaction_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "BillGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
