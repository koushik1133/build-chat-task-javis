/**
 * The part of `./types` that screens import. No zod here, so it stays out of browser bundles; `./types` re-exports
 * all of it, so server code is unchanged.
 */
import type { ListingKind } from "./types";

export const LISTING_KINDS = ["agent", "playbook", "automation", "pack"] as const;
export const VISIBILITIES = ["private", "org", "public"] as const;
export const CATEGORIES = ["sales", "marketing", "support", "operations", "finance", "content", "research", "industry", "other"] as const;
export const SORTS = ["popular", "newest", "rating", "title"] as const;
export const KIND_LABELS: Record<ListingKind, string> = { agent: "Agent", playbook: "Playbook", automation: "Automation", pack: "Record pack" };
export const KIND_PLURALS: Record<ListingKind, string> = { agent: "Agents", playbook: "Playbooks", automation: "Automations", pack: "Record packs" };
export function isListingKind(v: unknown): v is ListingKind {
  return typeof v === "string" && (LISTING_KINDS as readonly string[]).includes(v);
}
