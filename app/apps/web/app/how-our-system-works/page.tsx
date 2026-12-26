import type { Metadata } from "next";
import { LegalPage } from "@/components/public/LegalPage";
import { AI_DISCLOSURE } from "@/lib/legal/content";
import { PRODUCT_NAME } from "@/lib/product";

export const metadata: Metadata = { title: `How our system works | ${PRODUCT_NAME}` };

export default function Page() { return <LegalPage doc={AI_DISCLOSURE} />; }
