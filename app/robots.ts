import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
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
    sitemap: "https://biolio.site/sitemap.xml",
  };
}
