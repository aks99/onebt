import type { Metadata } from "next";
import { LegalPage } from "@/components/public/LegalPage";
import { ETHICS } from "@/lib/legal/content";
import { PRODUCT_NAME } from "@/lib/product";

export const metadata: Metadata = { title: `Ethics Policy | ${PRODUCT_NAME}` };

export default function Page() { return <LegalPage doc={ETHICS} />; }
