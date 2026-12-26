"use client";
import { usePathname } from "next/navigation";
import { PREVIEW_OFF, PREVIEW_PARAM, PREVIEW_ROLES, PREVIEW_ROLE_LABEL, type PreviewRole } from "@/lib/preview/gate";

// The quick switch in the preview banner. Plain links, not client-side navigation: the role is set by the
// middleware from ?a=..., so a switch has to be a real request. The current pathname is kept.
export function PreviewRoleLinks({ role }: { role: PreviewRole }) {
  const pathname = usePathname() || "/";
  const link = "inline-flex min-h-8 items-center rounded px-2 underline";
  return (
    <span className="flex flex-wrap items-center gap-1">
      {PREVIEW_ROLES.map((r) => (
        <a key={r} href={`${pathname}?${PREVIEW_PARAM}=${r}`} aria-current={r === role ? "true" : undefined} className={link} style={r === role ? { fontWeight: 600, textDecoration: "none" } : undefined}>
          {PREVIEW_ROLE_LABEL[r]}
        </a>
      ))}
      <a href={`${pathname}?${PREVIEW_PARAM}=${PREVIEW_OFF}`} className={link}>Exit preview</a>
    </span>
  );
}
