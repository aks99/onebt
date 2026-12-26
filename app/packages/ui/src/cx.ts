// Joins class names, skipping the empty ones. In a file of its own so button.tsx (a client file) and primitives.tsx
// can both use it without importing each other.
export function cx(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(" ");
}
