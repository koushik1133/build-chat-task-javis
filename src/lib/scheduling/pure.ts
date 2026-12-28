/** Pure helpers for classes, waitlists, session packs and service jobs. No DB imports: safe for client components. */

export const RESOURCE_KINDS = ["room", "equipment", "vehicle", "other"] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

export const SESSION_STATUSES = ["scheduled", "cancelled", "completed"] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const SEAT_STATUSES = ["booked", "cancelled", "attended", "no_show"] as const;
export type SeatStatus = (typeof SEAT_STATUSES)[number];

export const WAITLIST_STATUSES = ["waiting", "offered", "claimed", "expired", "cancelled"] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];

/** Minutes a waitlist offer stays claimable before it moves to the next person. */
export const WAITLIST_OFFER_MINUTES = 30;

export interface WaitlistLike {
  id: string;
  position: number;
  status: WaitlistStatus;
  offer_expires_at: string | Date | null;
  created_at?: string | Date | null;
}

export interface PromotionPlan {
  /** Offers whose window has passed: mark expired. */
  expire: string[];
  /** Waiting entries to offer a seat to, in order. */
  offer: string[];
}

/**
 * Decide who gets the next offers. Seats held by live offers count as taken, so a seat is never
 * offered to two people at once; expired offers release their seat to the next person in line.
 */
export function planPromotions(entries: readonly WaitlistLike[], capacity: number, bookedCount: number, now: Date): PromotionPlan {
  const expire: string[] = [];
  let liveOffers = 0;
  for (const e of entries) {
    if (e.status !== "offered") continue;
    const exp = e.offer_expires_at ? new Date(e.offer_expires_at).getTime() : 0;
    if (exp <= now.getTime()) expire.push(e.id);
    else liveOffers += 1;
  }
  let free = Math.max(0, capacity - bookedCount - liveOffers);
  const waiting = entries
    .filter((e) => e.status === "waiting")
    .sort((a, b) => a.position - b.position || new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime() || a.id.localeCompare(b.id));
  const offer: string[] = [];
  for (const e of waiting) {
    if (free <= 0) break;
    offer.push(e.id);
    free -= 1;
  }
  return { expire, offer };
}

export interface PackLike {
  id: string;
  booking_type_id: string | null;
  remaining: number;
  expires_at: string | Date | null;
}

/** Packs that can pay for a seat of `bookingTypeId`, best first: type-specific before "any", soonest expiry first. */
export function usablePacks<T extends PackLike>(packs: readonly T[], bookingTypeId: string | null, now: Date): T[] {
  const live = packs.filter((p) => p.remaining > 0 && (!p.expires_at || new Date(p.expires_at).getTime() > now.getTime()) && (p.booking_type_id === null || p.booking_type_id === bookingTypeId));
  const exp = (p: T) => (p.expires_at ? new Date(p.expires_at).getTime() : Number.MAX_SAFE_INTEGER);
  return [...live].sort((a, b) => Number(a.booking_type_id === null) - Number(b.booking_type_id === null) || exp(a) - exp(b) || a.id.localeCompare(b.id));
}

/* ---------- service jobs ---------- */

export const JOB_STATUSES = ["unscheduled", "scheduled", "en_route", "on_site", "completed", "cancelled", "invoiced"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const JOB_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type JobPriority = (typeof JOB_PRIORITIES)[number];

const JOB_TRANSITIONS: Record<JobStatus, readonly JobStatus[]> = {
  unscheduled: ["scheduled", "cancelled"],
  scheduled: ["unscheduled", "en_route", "on_site", "completed", "cancelled"],
  en_route: ["scheduled", "on_site", "completed", "cancelled"],
  on_site: ["completed", "cancelled"],
  completed: ["invoiced"],
  cancelled: ["unscheduled"],
  invoiced: [],
};

export function canTransitionJob(from: JobStatus, to: JobStatus): boolean {
  return JOB_TRANSITIONS[from]?.includes(to) ?? false;
}

export function isJobStatus(v: unknown): v is JobStatus {
  return typeof v === "string" && (JOB_STATUSES as readonly string[]).includes(v);
}

export interface ChecklistItem {
  id: string;
  label: string;
  required: boolean;
  done: boolean;
  notes: string | null;
  photo_ids: string[];
}

export interface JobPart {
  product_id: string;
  qty: number;
}

export interface JobSignature {
  name: string;
  /** SVG path data ("M x y L x y …") of the drawn signature; null when the typed alternative was used. */
  svg_path: string | null;
  signed_at: string;
  ip: string | null;
  typed: boolean;
}

export interface SiteAddress {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  country?: string | null;
}

function parseArray(raw: string | null | undefined): unknown[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function parseChecklist(raw: string | null | undefined): ChecklistItem[] {
  const out: ChecklistItem[] = [];
  for (const v of parseArray(raw)) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    if (typeof o.label !== "string" || !o.label.trim()) continue;
    out.push({
      id: typeof o.id === "string" && o.id ? o.id : `item-${out.length + 1}`,
      label: o.label.trim().slice(0, 300),
      required: o.required === true,
      done: o.done === true,
      notes: typeof o.notes === "string" && o.notes ? o.notes.slice(0, 2000) : null,
      photo_ids: Array.isArray(o.photo_ids) ? o.photo_ids.filter((p): p is string => typeof p === "string").slice(0, 20) : [],
    });
  }
  return out.slice(0, 100);
}

/** Fresh checklist state from template items (`{ label, required }`). */
export function checklistFromTemplate(items: ReadonlyArray<{ label: string; required?: boolean }>): ChecklistItem[] {
  return items
    .filter((i) => i.label.trim())
    .slice(0, 100)
    .map((i, idx) => ({ id: `item-${idx + 1}`, label: i.label.trim().slice(0, 300), required: i.required === true, done: false, notes: null, photo_ids: [] }));
}

export function missingRequiredItems(checklist: readonly ChecklistItem[]): ChecklistItem[] {
  return checklist.filter((i) => i.required && !i.done);
}

export function parseParts(raw: string | null | undefined): JobPart[] {
  const merged = new Map<string, number>();
  for (const v of parseArray(raw)) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const qty = typeof o.qty === "number" ? o.qty : Number(o.qty);
    if (typeof o.product_id !== "string" || !o.product_id || !Number.isFinite(qty) || qty <= 0) continue;
    merged.set(o.product_id, (merged.get(o.product_id) ?? 0) + Math.floor(qty));
  }
  return [...merged].filter(([, qty]) => qty > 0).map(([product_id, qty]) => ({ product_id, qty }));
}

export function parseStringArray(raw: string | null | undefined): string[] {
  return [...new Set(parseArray(raw).filter((v): v is string => typeof v === "string" && v.length > 0))];
}

export function parseSignature(raw: string | null | undefined): JobSignature | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    if (typeof o.name !== "string" || typeof o.signed_at !== "string") return null;
    return { name: o.name, svg_path: typeof o.svg_path === "string" ? o.svg_path : null, signed_at: o.signed_at, ip: typeof o.ip === "string" ? o.ip : null, typed: o.typed === true };
  } catch {
    return null;
  }
}

export function parseAddress(raw: string | null | undefined): SiteAddress | null {
  if (!raw) return null;
  try {
    const o: unknown = JSON.parse(raw);
    return o && typeof o === "object" && !Array.isArray(o) ? (o as SiteAddress) : null;
  } catch {
    return null;
  }
}

export function formatAddress(a: SiteAddress | null | undefined): string {
  if (!a) return "";
  return [a.line1, a.line2, a.city, [a.state, a.postal_code].filter(Boolean).join(" "), a.country].map((s) => (s ?? "").trim()).filter(Boolean).join(", ");
}

/** Only absolute/relative move/line/curve commands and numbers: never markup. Max 20k chars. */
const SVG_PATH_RE = /^[MmLlHhVvCcSsQqTtZz0-9eE\s,.\-+]*$/;

export function isSafeSvgPath(path: unknown): path is string {
  return typeof path === "string" && path.length > 0 && path.length <= 20_000 && SVG_PATH_RE.test(path) && /^[Mm]/.test(path.trim());
}

/** Points captured from a canvas → compact SVG path data. Strokes are arrays of [x, y]. */
export function strokesToSvgPath(strokes: ReadonlyArray<ReadonlyArray<readonly [number, number]>>): string {
  const r = (n: number) => String(Math.round(n * 10) / 10);
  const parts: string[] = [];
  for (const stroke of strokes) {
    if (stroke.length === 0) continue;
    parts.push(`M${r(stroke[0][0])} ${r(stroke[0][1])}`);
    if (stroke.length === 1) parts.push(`l0.1 0.1`);
    for (let i = 1; i < stroke.length; i++) parts.push(`L${r(stroke[i][0])} ${r(stroke[i][1])}`);
  }
  return parts.join(" ");
}

/** Customer-facing ETA line for the "on the way" notification. */
export function etaText(scheduledStart: string | Date | null, now: Date, timezone: string): string {
  if (!scheduledStart) return "Your technician is on the way.";
  const start = new Date(scheduledStart);
  const mins = Math.round((start.getTime() - now.getTime()) / 60_000);
  let at = "";
  try {
    at = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(start);
  } catch {
    at = start.toISOString().slice(11, 16);
  }
  if (mins <= 5) return "Your technician is on the way and should arrive shortly.";
  if (mins <= 90) return `Your technician is on the way and should arrive in about ${Math.round(mins / 5) * 5} minutes (around ${at}).`;
  return `Your technician is on the way and should arrive around ${at}.`;
}

/** Labour minutes for a completed job: explicit value wins, else on-site → completed, else scheduled duration. */
export function labourMinutes(job: { labour_minutes?: number | null; on_site_at?: string | Date | null; completed_at?: string | Date | null; scheduled_start?: string | Date | null; scheduled_end?: string | Date | null }): number {
  if (job.labour_minutes && job.labour_minutes > 0) return Math.floor(job.labour_minutes);
  const span = (a?: string | Date | null, b?: string | Date | null) => (a && b ? Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000)) : 0);
  return span(job.on_site_at, job.completed_at) || span(job.scheduled_start, job.scheduled_end);
}
