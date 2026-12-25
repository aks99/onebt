import { PREVIEW_ROLE_LABEL } from "@/lib/preview/gate";
import { activePreviewRole } from "@/lib/preview/server";
import { PreviewRoleLinks } from "./PreviewRoleLinks";

// Shown only while a no-login preview role is active (lib/preview). It renders nothing, and reads nothing from the
// request, when the preview gate is closed.
export async function PreviewBanner() {
  const role = await activePreviewRole();
  if (!role) return null;
  return (
    <aside
      aria-label="Preview mode"
      data-preview-banner={role}
      className="no-print t-metadata"
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: "2px 12px", padding: "2px 12px", background: "var(--surface-2)", color: "var(--text)", borderBottom: "1px solid var(--border-subtle)" }}
    >
      <span>Preview: <strong>{PREVIEW_ROLE_LABEL[role]}</strong>. Sample data, nothing is saved.</span>
      <PreviewRoleLinks role={role} />
    </aside>
  );
}

// What a preview visitor sees on a staff-only screen their role cannot open.
export function PreviewStaffOnly({ role, area, needs }: { role: keyof typeof PREVIEW_ROLE_LABEL; area: string; needs: string }) {
  return (
    <section role="status" data-preview-denied className="mx-auto flex max-w-xl flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <h1 className="t-title">{area} is for {needs} only</h1>
      <p className="t-body text-[var(--text-secondary)]">You are previewing the {PREVIEW_ROLE_LABEL[role]} role, which cannot open this screen. A signed-in member without the role is sent back to Today.</p>
      <p className="flex flex-wrap gap-3 t-compact">
        <a className="inline-flex min-h-11 items-center underline" href="?a=admin">Switch to the admin preview</a>
        <a className="inline-flex min-h-11 items-center underline" href="/today">Go to Today</a>
      </p>
    </section>
  );
}
