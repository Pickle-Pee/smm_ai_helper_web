import type { NextConfig } from "next";

const allowIndexing = process.env.ALLOW_INDEXING === "true";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  ...(allowIndexing ? [] : [{ key: "X-Robots-Tag", value: "noindex, nofollow" }]),
];

const nextConfig: NextConfig = {
  env: {
    CABINET_ENABLED: process.env.CABINET_ENABLED === "true" ? "true" : "false",
    DOCUMENTS_UI_ENABLED: process.env.DOCUMENTS_UI_ENABLED === "true" ? "true" : "false",
    WORKSPACE_UI_ENABLED: process.env.WORKSPACE_UI_ENABLED === "true" ? "true" : "false",
    WORKSPACE_IMAGES_UI_ENABLED: process.env.WORKSPACE_IMAGES_UI_ENABLED === "true" ? "true" : "false",
    EMAIL_AUTH_UI_ENABLED: process.env.EMAIL_AUTH_UI_ENABLED === "true" ? "true" : "false",
    ACCOUNT_LINK_UI_ENABLED: process.env.ACCOUNT_LINK_UI_ENABLED === "true" ? "true" : "false",
    EMAIL_ATTACHMENT_UI_ENABLED: process.env.EMAIL_ATTACHMENT_UI_ENABLED === "true" ? "true" : "false",
  },
  skipMiddlewareUrlNormalize: true,
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
    ];
  },
};

export default nextConfig;
