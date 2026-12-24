import { resolve } from "node:path";
import type { NextConfig } from "next";

// Headers sent with every page.
//  * The product is text only: camera, microphone and screen capture are refused at the browser level.
//  * The app cannot be framed by another site, cannot have its base address or plugins swapped, tells
//    browsers to keep to HTTPS, never guess content types, and send only the origin as referrer.
const securityHeaders = [
  { key: "Permissions-Policy", value: "camera=(), microphone=(), display-capture=(), geolocation=(), payment=(self)" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  outputFileTracingRoot: resolve(__dirname, "../.."),
  outputFileTracingIncludes: {
    "/*": ["../../packages/prompts/preamble.md", "../../packages/prompts/actions/**/*"],
    "/api/export/**": ["./lib/write/fonts/*"],
  },
  async headers() {
    return [{ source: "/(.*)", headers: securityHeaders }];
  },
};
export default nextConfig;
