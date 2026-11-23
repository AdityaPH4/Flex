-- AlterTable
ALTER TABLE "BenefitTransaction" ADD COLUMN     "voucherId" TEXT;

-- CreateIndex
CREATE INDEX "BenefitTransaction_voucherId_idx" ON "BenefitTransaction"("voucherId");

-- AddForeignKey
ALTER TABLE "BenefitTransaction" ADD CONSTRAINT "BenefitTransaction_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE SET NULL ON UPDATE CASCADE;

