import { notFound } from "next/navigation";
import { isPreviewEnabled } from "@/lib/preview/gate";

// Decided for each request, not once at build time: the gate reads the environment the deployment runs in.
export const dynamic = "force-dynamic";

// The component and screen previews are build tools, not product pages. They follow the same gate as the no-login
// preview roles: ENABLE_DEV_PREVIEW set to "1" or "true", and never on the production deployment. Everywhere else: 404.
export default function DevLayout({ children }: { children: React.ReactNode }) {
  if (!isPreviewEnabled()) notFound();
  return <>{children}</>;
}
