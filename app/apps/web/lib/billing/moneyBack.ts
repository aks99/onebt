// The 30-day money-back period belongs to the member's first purchase (pricing page: "30-day money-back on your
// first purchase"). The Plan page shows its deadline.
//
// The first purchase is the member's earliest paid subscription invoice, whatever happened to it afterwards. It
// must be picked before looking at refunds (Codex audit, finding 21): filtering refunded invoices out first made
// the next invoice look like the first one, so a member whose first purchase was refunded saw a new money-back
// deadline counted from a later purchase.

export const MONEY_BACK_DAYS = 30;

export interface FirstPurchaseInvoice { paid_at: string | null; refunded_cents: number | null; status: string | null }

/**
 * The money-back deadline to show, or null. `first` is the earliest paid subscription invoice. A first purchase that
 * was refunded, in full or in part, has used the offer: there is no deadline, and no later invoice starts a new one.
 */
export function moneyBackUntil(first: FirstPurchaseInvoice | null | undefined): Date | null {
  if (!first?.paid_at) return null;
  if (first.status !== "paid" || Number(first.refunded_cents ?? 0) !== 0) return null;
  const paid = new Date(first.paid_at).getTime();
  return Number.isNaN(paid) ? null : new Date(paid + MONEY_BACK_DAYS * 86400000);
}
