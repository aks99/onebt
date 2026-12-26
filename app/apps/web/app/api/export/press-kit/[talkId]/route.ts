import { NextResponse } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { officialVideoUrl } from "@/lib/amplify/rules";
import { isAllowedHttpsUrl, normalizePressKit, pressKitMarkdown } from "@/lib/amplify/phase2";
import { pressKitPdf } from "@/lib/write/exporters";
export const runtime = "nodejs";
export async function GET(req: Request, { params }: { params: Promise<{ talkId: string }> }) {
  const user = await currentUser(); if (!user) return NextResponse.json({ error: "UNAUTHENTICATED" }, { status: 401 });
  const { talkId } = await params, db = await supabaseServer();
  const { data: talk } = await db.from("talks").select("id, publication, published_url").eq("id", talkId).eq("user_id", user.id).maybeSingle();
  if (!talk) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  const { data, error } = await db.from("press_kits").select("content").eq("talk_id", talkId).maybeSingle();
  if (error || !data) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  const content = normalizePressKit(data.content);
  if (content) content.official_video_url = officialVideoUrl(talk) ?? "";
  if (!content || (content.contact_website && !isAllowedHttpsUrl(content.contact_website, true))) return NextResponse.json({ error: "INVALID_PRESS_KIT" }, { status: 400 });
  const format = new URL(req.url).searchParams.get("format") ?? "pdf";
  if (format === "md") return new Response(pressKitMarkdown(content), { headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": "attachment; filename=press-kit.md" } });
  if (format !== "pdf") return NextResponse.json({ error: "INVALID_FORMAT" }, { status: 400 });
  const bytes = await pressKitPdf(content);
  return new Response(new Uint8Array(bytes), { headers: { "content-type": "application/pdf", "content-disposition": "attachment; filename=press-kit.pdf" } });
}
