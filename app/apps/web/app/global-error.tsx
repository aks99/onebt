"use client";
import { ErrorScreen } from "@/components/analytics/ErrorScreen";

// Shown when the root layout itself fails, so it brings its own html and body.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <ErrorScreen error={error} reset={reset} bare />
      </body>
    </html>
  );
}
