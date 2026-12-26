import { PRODUCT_NAME } from "@/lib/product";

// The logo: the red circle, then the words. "One" takes the text colour of the surface it sits on. "Big Talk" takes the
// stage red for that surface. All of it comes from tokens, so the same markup is right on charcoal, on paper and in
// print. The typeface is set here, inline, so every place that shows the logo shows the same one; the place only picks
// the size.
const SPLIT = PRODUCT_NAME.indexOf(" ");
const FIRST = PRODUCT_NAME.slice(0, SPLIT);
const REST = PRODUCT_NAME.slice(SPLIT + 1);

// The circle from the favicon (app/icon.svg), with the same centre, radii and stroke. The view box is cropped to the
// ring, and the charcoal tile is left out because it would vanish on a charcoal header. Sized in em, so it grows with the
// words. The offset centres it on the capitals: Fraunces capitals are 0.7em tall, and (0.7 - 1) / 2 = -0.15.
// Decoration only: the words beside it already say the name.
function RedCircle() {
  return (
    <svg data-logo-mark aria-hidden="true" focusable="false" viewBox="12 12 40 40" className="mr-[0.3em] inline-block h-[1em] w-[1em] align-[-0.15em]">
      <circle cx="32" cy="32" r="17" fill="none" stroke="var(--accent-solid)" strokeWidth="5" />
      <circle cx="32" cy="32" r="7" fill="var(--text)" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span data-wordmark className={className ? `whitespace-nowrap ${className}` : "whitespace-nowrap"} style={{ fontFamily: "var(--font-display)" }}>
      <RedCircle />
      <span className="text-[var(--text)]">{FIRST}</span>{" "}
      <span className="text-[var(--accent-text)]">{REST}</span>
    </span>
  );
}
