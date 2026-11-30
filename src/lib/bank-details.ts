/**
 * Banking details shown to students after they register.
 *
 * ⚠️  DEMO PLACEHOLDERS — replace every value below with IV Consulting's real account
 * before going live. The "DEMO" markers are deliberate so a real account never ships
 * by accident.
 *
 * Anything left as an empty string is hidden from the card. If `accountNumber` is
 * empty, `hasBankDetails()` returns false and the student sees a "contact IV Consulting"
 * fallback instead of a half-empty card.
 */
export const BANK_DETAILS = {
  accountName: "IV Consulting (Pty) Ltd — DEMO",
  bank: "Demo Bank",
  accountNumber: "0000 0000 0000",
  accountType: "Cheque / Current",
  branchCode: "000000",
};

export const PAYMENT_PLAN_AMOUNTS = {
  once_off: { amount: "R6,000", note: "once-off payment" },
  monthly: { amount: "R1,200", note: "first of 6 monthly instalments (R7,200 in total)" },
} as const;

export function hasBankDetails() {
  return Boolean(BANK_DETAILS.accountNumber.trim());
}