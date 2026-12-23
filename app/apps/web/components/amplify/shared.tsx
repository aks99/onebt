"use client";
import { useState } from "react";
import { Button } from "@onebigtalk/ui";
import { Gate, gateFor } from "@/components/Gate";
import { TEDX_COMPLIANCE_LINE } from "@/lib/phase2-client";

export const taClass = "w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-2 t-body";
export const inputClass = "h-11 w-full min-w-0 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2 t-compact";

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return <Button size="sm" variant="ghost" className="min-h-11" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* clipboard unavailable; text is on screen */ } }}>{done ? "Copied" : label}</Button>;
}

export type Msg = { code: string; message: string } | null;
export function MsgBanner({ msg, what, onClear }: { msg: Msg; what: string; onClear: () => void }) {
  if (!msg) return null;
  const gate = gateFor(msg.code, msg.message, what);
  return gate ? <Gate {...gate} onNotNow={onClear} /> : <p role="alert" className="t-compact text-[var(--danger-text)]">{msg.message}</p>;
}
export function ComplianceNote({ extra }: { extra?: string }) {
  return <p className="t-metadata rounded-[var(--radius)] bg-[var(--surface-2)] p-3 text-[var(--text-secondary)]">{TEDX_COMPLIANCE_LINE}{extra ? " " + extra : ""}</p>;
}
export function PageHead({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><h1 className="t-page-title">{title}</h1><p className="t-compact text-[var(--text-secondary)]">{children}</p></div>;
}
export function Notice({ text }: { text: string | null }) { return text ? <p role="status" className="t-compact text-[var(--accent-text)]">{text}</p> : null; }
