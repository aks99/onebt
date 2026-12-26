import { redirect } from "next/navigation";
import { cache } from "react";
import { currentUser, supabaseServer } from "@/lib/supabase/server";

// Role checks for server components and actions (5.5). The database enforces the same with RLS and
// security-definer functions; this only decides what to render and which calls to attempt.
// Shared inside one page render, like currentUser.
export const currentRole = cache(async (): Promise<{ userId: string; role: "member" | "coach" | "curator" | "admin"; access: string } | null> => {
  const user = await currentUser();
  if (!user) return null;
  const sb = await supabaseServer();
  const { data } = await sb.from("user_roles").select("role, access").eq("user_id", user.id).maybeSingle();
  if (!data) return null;
  if (data.access !== "active") return null;
  return { userId: user.id, role: data.role, access: data.access };
});

export async function requireCurator() {
  const r = await currentRole();
  if (!r) redirect("/login?next=/curate");
  if (r.role !== "curator" && r.role !== "admin") redirect("/today");
  return r;
}

export async function assertCurator() {
  const r = await currentRole();
  if (!r || (r.role !== "curator" && r.role !== "admin")) throw new Error("permission denied");
  return r;
}

export async function requireAdmin() {
  const r = await currentRole();
  if (!r) redirect("/login?next=/admin");
  if (r.role !== "admin") redirect("/today");
  return r;
}
export async function assertAdmin() {
  const r = await currentRole();
  if (!r || r.role !== "admin") throw new Error("permission denied");
  return r;
}
