import type { Metadata } from "next";
import { LegalPage } from "@/components/public/LegalPage";
import { PRIVACY } from "@/lib/legal/content";
import { PRODUCT_NAME } from "@/lib/product";

export const metadata: Metadata = { title: `Privacy Policy | ${PRODUCT_NAME}` };

export default function Page() { return <LegalPage doc={PRIVACY} />; }
