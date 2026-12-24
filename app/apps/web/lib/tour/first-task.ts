import { safeNextPath } from "@/lib/security/safePath";

// Reads the active Start link inside Today's NextStepCard for the finish-card handoff.
// Validates the authored href via safeNextPath so external or script URLs are always rejected.

function isAnchorVisible(el: HTMLAnchorElement): boolean {
  if (el.hidden) return false;
  if (el.getAttribute("aria-hidden") === "true") return false;
  const view = el.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === "function") {
    let cur: Element | null = el;
    while (cur) {
      const style = view.getComputedStyle(cur);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
        return false;
      }
      cur = cur.parentElement;
    }
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const clientRects = typeof el.getClientRects === "function" ? el.getClientRects() : null;
  if (clientRects && clientRects.length === 0) return false;
  return true;
}

export function readFirstTask(doc: Document): { el: HTMLAnchorElement; href: string } | null {
  const el = doc.querySelector<HTMLAnchorElement>('a[data-tour="first-task"]');
  if (!el || !isAnchorVisible(el)) return null;
  const rawHref = el.getAttribute("href");
  if (!rawHref || rawHref.trim() === "" || rawHref.trim().startsWith("#")) return null;
  const safe = safeNextPath(rawHref, "");
  if (!safe) return null;
  return { el, href: safe };
}
