import { notFound } from "next/navigation";

// The component and screen previews are build tools, not product pages. They render on a developer's
// machine, and on a deployment only when ENABLE_DEV_PREVIEW=1 is set on purpose. Everywhere else: 404.
export default function DevLayout({ children }: { children: React.ReactNode }) {
  const allowed = process.env.NODE_ENV !== "production" || process.env.ENABLE_DEV_PREVIEW === "1";
  if (!allowed) notFound();
  return <>{children}</>;
}
