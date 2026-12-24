-- Discount vouchers: percent% off one bill, up to the voucher's amount.
ALTER TABLE "Voucher" ADD COLUMN "percent" INTEGER;
ALTER TABLE "BenefitTransaction" ADD COLUMN "billAmount" DECIMAL(10,2);
