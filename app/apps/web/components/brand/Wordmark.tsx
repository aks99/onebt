import { PRODUCT_NAME } from "@/lib/product";

// The logo in words. "One" takes the text colour of the surface it sits on. "Big Talk" takes the stage red for that
// surface. Both come from tokens, so the same markup is right on charcoal, on paper and in print.
const SPLIT = PRODUCT_NAME.indexOf(" ");
const FIRST = PRODUCT_NAME.slice(0, SPLIT);
const REST = PRODUCT_NAME.slice(SPLIT + 1);

export function Wordmark({ className }: { className?: string }) {
  return (
    <span data-wordmark className={className ? `whitespace-nowrap ${className}` : "whitespace-nowrap"}>
      <span className="text-[var(--text)]">{FIRST}</span>{" "}
      <span className="text-[var(--accent-text)]">{REST}</span>
    </span>
  );
}
