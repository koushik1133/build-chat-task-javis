import type { MetadataRoute } from "next";
import { siteUrl } from "@/components/site/meta";
import { INDUSTRIES, SERVICES } from "@/components/site/services";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  return ["", "/services", "/for", "/how-it-connects", "/pricing", "/integrations", "/switch", "/security", "/contact", "/privacy", "/terms", ...SERVICES.map((s) => `/services/${s.slug}`), ...INDUSTRIES.map((i) => `/for/${i.slug}`)].map((p) => ({ url: `${base}${p}` }));
}
