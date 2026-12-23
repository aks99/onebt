import { AdminReviews } from "@/components/admin/AdminReviews";
import { PRICING } from "@/lib/product";

export const dynamic = "force-dynamic";

// Decision 5A: coach fulfillment queue for the paid $497 reviews (admin only, enforced by the admin layout).
export default function AdminReviewsPage() {
  return (
    <div className="flex flex-col gap-4">
      <div><h2 className="t-section">Human reviews</h2><p className="t-compact text-[var(--text-secondary)]">Written return within {PRICING.addons.slaBusinessDays} business days of the member's submission. One organizer-eyes paragraph, up to three tracked-change edits, one next step.</p></div>
      <AdminReviews />
    </div>
  );
}
