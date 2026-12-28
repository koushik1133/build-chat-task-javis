import { DEFAULT_BRANDING, type Branding } from "@/lib/branding";

/** Public pages speak for the business: until it sets a brand name, show the organisation's own name, not ours. */
export function namedBranding(branding: Branding, orgName: string | null | undefined): Branding {
  return orgName && branding.brand_name === DEFAULT_BRANDING.brand_name ? { ...branding, brand_name: orgName } : branding;
}
