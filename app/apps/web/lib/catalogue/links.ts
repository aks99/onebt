// Links on the Event Finder that change one setting and keep the rest (A2-L4).

/** The Finder address with every other search parameter kept and only "local" (Near you) set or removed. */
export function nearYouHref(sp: Record<string, string | undefined>, on: boolean): string {
  const q = new URLSearchParams(Object.entries(sp).filter(([k, v]) => k !== "local" && typeof v === "string" && v !== "") as [string, string][]);
  if (on) q.set("local", "1");
  const qs = q.toString();
  return `/find/events${qs ? `?${qs}` : ""}`;
}
