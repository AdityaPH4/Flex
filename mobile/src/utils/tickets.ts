import type { TicketCategory, TicketStatus } from "@/api/types";

export const SUBJECT_MAX = 80;
export const MESSAGE_MAX = 2000;

export const TICKET_CATEGORIES: { value: TicketCategory; label: string; hint: string }[] = [
  { value: "HR_BENEFITS", label: "HR & Benefits Query", hint: "Your balance, allowance, vouchers or a payment. Goes to HR." },
  { value: "TECHNICAL", label: "Technical Issue", hint: "The app isn't working as it should. Goes to our tech team." },
];

export const categoryLabel = (c: TicketCategory) => TICKET_CATEGORIES.find((x) => x.value === c)?.label ?? c;

// Answered is gold: a reply is waiting for the employee to read.
export const STATUS_LOOK: Record<TicketStatus, { label: string; tone: "gold" | "sage" | "muted" }> = {
  OPEN: { label: "Open", tone: "sage" },
  ANSWERED: { label: "Answered", tone: "gold" },
  RESOLVED: { label: "Resolved", tone: "muted" },
};
