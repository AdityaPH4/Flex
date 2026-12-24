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

// Everyone paying the same bill (same outlet + bill number) and what the bill adds up to.
export interface BillPayer {
  name: string;
  amount: number;
  you: boolean;
  voucher: boolean; // a voucher applied by the cashier, not someone paying from their phone
}
export interface Bill {
  total: number;
  payers: BillPayer[];
}

export interface Voucher {
  id: string;
  code: string; // 6 digits
  amount: number; // a discount voucher's ceiling (the most it takes off a bill)
  percent?: number | null; // null/absent = a fixed voucher; a number = percent% off one bill, up to amount
  status: "active" | "pending" | "used" | "revoked" | "expired"; // pending = the cashier has put it on a bill and hasn't accepted yet ("In progress")
  bill?: { billNo: string | null; outlet: string | null }; // only while pending
  createdAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  note: string | null; // the owner's own reminder of who it's for
  validTill: string; // YYYY-MM-DD, the last day of the month it was created in
}

export interface ReconciliationCodeResponse {
  code: string;
  expiresAt: string;
  expiresInSeconds: number;
}

// Support tickets (Help tab). HR_BENEFITS goes to HR, TECHNICAL to the tech person.
export type TicketCategory = "HR_BENEFITS" | "TECHNICAL";
export type TicketStatus = "OPEN" | "ANSWERED" | "RESOLVED"; // OPEN = waiting for the team

export interface Ticket {
  id: string;
  number: number; // shown as #12
  category: TicketCategory;
  subject: string;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string; // last activity
}

export interface TicketMessage {
  id: string;
  from: string; // "you", "HR team" or "Tech support"
  body: string;
  createdAt: string;
}

export interface TicketDetail extends Ticket {
  messages: TicketMessage[];
}

export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(code);
  }
}
