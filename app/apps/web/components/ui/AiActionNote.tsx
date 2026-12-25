// The line under an AI button: how long it takes and what it uses. Built with aiNote() from lib/ui/copy.
export function AiActionNote({ children }: { children: React.ReactNode }) {
  return <p data-ai-note className="t-compact text-[var(--text-secondary)]">{children}</p>;
}
