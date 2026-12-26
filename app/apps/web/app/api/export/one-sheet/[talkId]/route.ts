import { NextResponse } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { exportUnavailable } from "@/lib/errors/unavailable";
import { loadOneSheetData } from "@/lib/phase2b/server";
import { buildOneSheetMarkdown, buildOneSheetPdf } from "@/lib/phase2b/validators";

export const runtime = "nodejs";

const file = (body: BodyInit, type: string, name: string) =>
  new NextResponse(body, { headers: { "Content-Type": type, "Content-Disposition": `attachment; filename="${name}"`, "X-Content-Type-Options": "nosniff" } });

export async function GET(req: Request, { params }: { params: Promise<{ talkId: string }> }) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const { talkId } = await params;
  const sb = await supabaseServer();
  const { data: talk, error } = await sb.from("talks").select("id").eq("id", talkId).eq("user_id", user.id).maybeSingle();
  if (error) return exportUnavailable();
  if (!talk) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  const format = new URL(req.url).searchParams.get("format") || "pdf";
  if (format !== "md" && format !== "pdf") return NextResponse.json({ error: "INVALID_FORMAT" }, { status: 400 });
  const sheet = await loadOneSheetData(sb, user.id, talkId);
  if (!sheet) return exportUnavailable();
  return format === "md"
    ? file(buildOneSheetMarkdown(sheet), "text/markdown; charset=utf-8", "speaker-one-sheet.md")
    : file((await buildOneSheetPdf(sheet)) as BodyInit, "application/pdf", "speaker-one-sheet.pdf");
}
