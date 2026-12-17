import type { NextConfig } from "next";

const isDevelopment = process.env.NODE_ENV !== "production";
const LOCALHOST_HOST_PATTERN = "(?:localhost|127\\.0\\.0\\.1)(?::\\d+)?";

function buildContentSecurityPolicy(upgradeInsecure: boolean, allowLocalSupabase = false): string {
  const localSupabaseConnect = allowLocalSupabase
    ? " http://127.0.0.1:54321 http://localhost:54321 ws://127.0.0.1:54321 ws://localhost:54321"
    : "";
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "form-action 'self' https://checkout.razorpay.com",
    `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""} https://checkout.razorpay.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' https:",
    "font-src 'self' data:",
    `connect-src 'self'${localSupabaseConnect} https://*.supabase.co wss://*.supabase.co https://api.razorpay.com https://api.cloudinary.com`,
    "frame-src 'self' https://checkout.razorpay.com https://www.youtube-nocookie.com https://player.vimeo.com https://drive.google.com",
    ...(upgradeInsecure ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

const baseSecurityHeaders = [
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "X-Frame-Options",
    value: "SAMEORIGIN",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
];

const trackedLinkNoReferrerHeaderRule = {
  source: "/l/:path*",
  headers: [
    {
      key: "Referrer-Policy",
      value: "no-referrer",
    },
  ],
};

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Portfolio images are served through their permission-checked route on every request.
  // Only the public template artwork belongs in the shared image optimizer cache.
  images: { localPatterns: [{ pathname: "/templates/*.webp", search: "" }] },
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    agentUpgrade: "security",
    ...(process.env.NEXT_TURBOPACK_DEV_FS_CACHE === "false"
      ? { turbopackFileSystemCacheForDev: false }
      : {}),
  },
  turbopack: {
    root: process.cwd(),
    rules: {
      "globals.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    if (isDevelopment) {
      return [
        {
          source: "/(.*)",
          headers: [
            ...baseSecurityHeaders,
            {
              key: "Content-Security-Policy",
              value: buildContentSecurityPolicy(false, true),
            },
          ],
        },
        trackedLinkNoReferrerHeaderRule,
      ];
    }

    return [
      {
        source: "/(.*)",
        has: [{ type: "host", value: LOCALHOST_HOST_PATTERN }],
        headers: [
          ...baseSecurityHeaders,
          {
            key: "Content-Security-Policy",
            value: buildContentSecurityPolicy(false, true),
          },
        ],
      },
      {
        source: "/(.*)",
        missing: [{ type: "host", value: LOCALHOST_HOST_PATTERN }],
        headers: [
          ...baseSecurityHeaders,
          {
            key: "Content-Security-Policy",
            value: buildContentSecurityPolicy(true),
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
        ],
      },
      trackedLinkNoReferrerHeaderRule,
    ];
  },
};

export default nextConfig;
