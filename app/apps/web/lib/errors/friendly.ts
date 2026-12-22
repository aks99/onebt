export function friendlyDatabaseError(error: unknown, fallback: string): string {
  const message = String((error as { message?: unknown } | null)?.message ?? error ?? "");
  if (message.includes("MEMBER_ROW_LIMIT")) return "You’ve reached the storage limit for this kind of work. Remove an old item before adding another.";
  return fallback;
}
