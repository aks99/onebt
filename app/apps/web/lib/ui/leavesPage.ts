// Would following this link replace the current page (and so drop unsaved edits)?
// False for links that open elsewhere (new tab, download, export file, mail) and for jumps within the same page.
export function leavesPage(link: { href: string; target?: string | null; download?: boolean }, currentHref: string): boolean {
  if (link.download) return false;
  if (link.target && link.target !== "_self") return false;
  let to: URL, from: URL;
  try { to = new URL(link.href, currentHref); from = new URL(currentHref); } catch { return false; }
  if (to.protocol !== "http:" && to.protocol !== "https:") return false;
  // File downloads served by the app keep the page open.
  if (to.origin === from.origin && to.pathname.startsWith("/api/export/")) return false;
  // Same page, only the #anchor differs: nothing is lost.
  if (to.origin === from.origin && to.pathname === from.pathname && to.search === from.search) return false;
  return true;
}
