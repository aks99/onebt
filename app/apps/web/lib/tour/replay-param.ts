// Strips the replay query parameter (`tour=1`) from a URL while preserving other params and fragment.

export function stripTourParam(href: string): { found: boolean; url: string } {
  const u = new URL(href, "https://site.invalid");
  const found = u.searchParams.get("tour") === "1";
  u.searchParams.delete("tour");
  return { found, url: u.pathname + u.search + u.hash };
}
