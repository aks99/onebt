import { NextResponse } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentRole } from "@/lib/roles";
import { businessDaysRemaining, classifySla } from "@/lib/reviews/sla";

export async function GET() {
  if (!await currentUser()) return NextResponse.json({ error: "NOT_AUTHENTICATED" }, { status: 401 });
  if ((await currentRole())?.role !== "admin") return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  const db = await supabaseServer();
  const { data, error } = await db.from("reviews").select("*").order("due_at");
  if (error) return NextResponse.json({ error: "LOAD_FAILED" }, { status: 500 });

  const { data: billing } = await db.rpc("admin_billing");
  const addons = (billing?.addons ?? []) as { id: string; email: string | null }[];
  const emailByPurchase = new Map(addons.map(({ id, email }) => [id, email]));
  const reviews = (data ?? []).map((review) => ({
    ...review,
    member_email: emailByPurchase.get(review.purchase_id) ?? null,
    sla_status: classifySla(review.status, review.due_at),
    business_days_remaining: businessDaysRemaining(review.due_at),
  })).sort((a, b) => Number(a.status === "returned") - Number(b.status === "returned") || a.due_at.localeCompare(b.due_at));
  return NextResponse.json({ reviews });
}
