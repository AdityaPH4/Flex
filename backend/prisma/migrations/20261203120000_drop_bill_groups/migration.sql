-- Join Payment (one OTP per bill, BillGroup) was rolled back: each payer has their own OTP again.
-- 20261203100000_bill_groups stays in the history (it was applied on production); this undoes it.

-- DropForeignKey
ALTER TABLE "BenefitTransaction" DROP CONSTRAINT "BenefitTransaction_groupId_fkey";

-- DropIndex
DROP INDEX "BenefitTransaction_groupId_idx";

-- AlterTable
ALTER TABLE "BenefitTransaction" DROP COLUMN "groupId";

-- DropTable
DROP TABLE "BillGroup";
