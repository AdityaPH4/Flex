export interface EmployeeProfile {
  id: string;
  employeeCode: string;
  name: string;
  photoUrl: string | null;
  designation: string | null;
  department: string | null;
  role: string;
  homeOutlet: string | null;
}

export interface CurrentBalance {
  year: number;
  month: number;
  allowance: number;
  used: number;
  held?: number; // set aside in active vouchers; optional so an older server still works
  remaining: number; // redeemable: what can still be spent or turned into a voucher
  validFrom: string | null; // YYYY-MM-DD; null = no limit on that side
  validTo: string | null;
  ended?: boolean; // valid-to (or last working) day is over; optional so an older server still works
}

export interface Transaction {
  id: string;
  outlet: string;
  amount: number;
  cashAmount: number | null;
  billNo: string | null;
  occurredAt: string;
  notes: string | null;
  voucher?: boolean; // a voucher of theirs was redeemed at the till; optional so an older server still works
  status: string;
  reconciliationCode: string | null;
}

export interface Voucher {
  id: string;
  code: string; // 6 digits
  amount: number;
  status: "active" | "used" | "revoked" | "expired";
  createdAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  validTill: string; // YYYY-MM-DD, the last day of the month it was created in
}

export interface ReconciliationCodeResponse {
  code: string;
  expiresAt: string;
  expiresInSeconds: number;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}
