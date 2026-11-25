import type { MetadataRoute } from "next";
import { siteUrl } from "@/components/site/meta";

export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/p/", "/m/", "/tickets/", "/checkin/", "/invite/", "/auth/"] }, sitemap: `${siteUrl()}/sitemap.xml` };
}
