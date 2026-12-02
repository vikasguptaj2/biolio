import type { MetadataRoute } from "next";

import { publicSiteOrigin } from "@/lib/server/bio/public";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/api/media/assets/"],
      disallow: [
        "/admin/",
        "/dashboard/",
        "/onboarding/",
        "/signin",
        "/signup",
        "/forgot-password",
        "/reset-password",
        "/api/",
        "/auth/",
        "/r/",
      ],
    },
    sitemap: publicSiteOrigin() + "/sitemap.xml",
  };
}
