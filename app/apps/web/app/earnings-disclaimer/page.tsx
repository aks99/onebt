import type { Metadata } from "next";
import { LegalPage } from "@/components/public/LegalPage";
import { EARNINGS_DISCLAIMER } from "@/lib/legal/content";
import { PRODUCT_NAME } from "@/lib/product";

export const metadata: Metadata = { title: `Earnings Disclaimer | ${PRODUCT_NAME}` };

export default function Page() { return <LegalPage doc={EARNINGS_DISCLAIMER} />; }
