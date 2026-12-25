"use client";
import { useState } from "react";
import { Button } from "@onebigtalk/ui";
import { Gate, gateFor } from "@/components/Gate";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { TEDX_COMPLIANCE_LINE } from "@/lib/phase2-client";

export const taClass = "w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-2 t-body";
export const inputClass = "h-11 w-full min-w-0 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2 t-body";

// Copies text and says so: "Copied" for a moment, or a plain note when the browser refuses the clipboard.
export function CopyButton({ text, label = "Copy", variant = "ghost", compact = false }: { text: string; label?: string; variant?: "ghost" | "secondary"; compact?: boolean }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const later = () => setTimeout(() => setState("idle"), 1800);
  return <Button size="sm" variant={variant} className={compact ? undefined : "min-h-11"} onClick={async () => { try { await navigator.clipboard.writeText(text); setState("done"); } catch { setState("failed"); } later(); }}><span aria-live="polite">{state === "done" ? "Copied" : state === "failed" ? "Select and copy by hand" : label}</span></Button>;
}

export type Msg = { code: string; message: string } | null;
export function MsgBanner({ msg, what, onClear }: { msg: Msg; what: string; onClear: () => void }) {
  if (!msg) return null;
  const gate = gateFor(msg.code, msg.message, what);
  return gate ? <Gate {...gate} onNotNow={onClear} /> : <ErrorNote>{msg.message}</ErrorNote>;
}
export function ComplianceNote({ extra }: { extra?: string }) {
  return <p className="t-metadata rounded-[var(--radius)] bg-[var(--surface-2)] p-3 text-[var(--text-secondary)]">{TEDX_COMPLIANCE_LINE}{extra ? " " + extra : ""}</p>;
}
export function PageHead({ title, children }: { title: string; children: React.ReactNode }) {
  return <div><h1 className="t-page-title">{title}</h1><p className="t-compact text-[var(--text-secondary)]">{children}</p></div>;
}
export function Notice({ text }: { text: string | null }) { return text ? <p role="status" className="t-compact text-[var(--success-text)]">{text}</p> : null; }

export interface LinterFlagItem { rule: string; quote: string; why: string; fix: string }
export function LinterNotice({ linterRan, flags }: { linterRan?: boolean; flags?: LinterFlagItem[] }) {
  const list = flags ?? [];
  if (linterRan !== false && list.length === 0) return null;
  return (
    <div role="status" className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">
      {linterRan === false && <p>Guideline checks did not run for this draft. Review the wording yourself before using it.</p>}
      {list.length > 0 && (
        <>
          <p className="font-medium">Guideline check flagged {list.length} {list.length === 1 ? "item" : "items"}:</p>
          <ul className="list-disc pl-5">
            {list.map((f, i) => (
              <li key={i}>
                <strong>{f.rule}</strong>: {f.why}{f.quote ? ` ("${f.quote}")` : ""}{f.fix ? ` Suggested fix: ${f.fix}` : ""}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
