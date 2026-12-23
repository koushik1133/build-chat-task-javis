/**
 * Saved business details as words a visitor would read. The workspace stores short codes ("salon") and, often, only a
 * country; printed as they are these read like a database row. Pure and client-safe.
 */

/** What the setup wizard and the business types save, in words. An empty value means "say nothing". */
const KINDS: Record<string, string> = {
  salon: "Hair and beauty",
  restaurant: "Food and drink",
  retail: "Shop",
  ecommerce: "Online shop",
  fitness: "Fitness and classes",
  trades: "Building and home services",
  events: "Events",
  education: "Classes and training",
  school: "Classes and training",
  nonprofit: "Charity",
  healthcare: "Health and care",
  legal: "Legal services",
  finance: "Financial services",
  realestate: "Property",
  agency: "Agency",
  startup: "",
  projects: "",
  hiring: "",
  other: "",
};

/** A whole country is not a place a local business is "in"; the setup wizard also fills one in unasked. */
const COUNTRIES = new Set([
  "united states", "united states of america", "usa", "us", "united kingdom", "uk", "canada", "australia", "india",
  "germany", "france", "spain", "mexico", "brazil", "united arab emirates", "uae", "other", "global", "worldwide",
]);

export function kindWords(data: { industry: string | null; businessType: string | null }): string | null {
  const raw = (data.industry?.trim() || data.businessType?.trim()) ?? "";
  if (!raw) return null;
  const known = KINDS[raw.toLowerCase()];
  if (known !== undefined) return known || null;
  // The owner's own words, with a capital to start them.
  const words = raw.replace(/_/g, " ");
  return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}

export function placeName(area: string | null): string | null {
  const place = area?.trim() ?? "";
  return place && !COUNTRIES.has(place.toLowerCase().replace(/\./g, "")) ? place : null;
}

/** "Hair and beauty in Leeds", or whichever half is known, or null. */
export function businessLine(data: { industry: string | null; businessType: string | null; area: string | null }): string | null {
  const kind = kindWords(data);
  const place = placeName(data.area);
  if (kind && place) return `${kind} in ${place}`;
  return kind ?? (place ? `Based in ${place}` : null);
}
