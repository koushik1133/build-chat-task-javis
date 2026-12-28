import { describe, expect, it } from "vitest";
import { generateOccurrences, validateRule, type RecurrenceRule } from "@/lib/scheduling/recurrence";
import { applyManualOrder, haversineKm, nearestNeighbourOrder, routeDistanceKm } from "@/lib/scheduling/routing";
import {
  canTransitionJob,
  checklistFromTemplate,
  etaText,
  isSafeSvgPath,
  labourMinutes,
  missingRequiredItems,
  parseParts,
  planPromotions,
  strokesToSvgPath,
  usablePacks,
  type WaitlistLike,
} from "@/lib/scheduling/pure";
import { pathToPolylines, renderJobReportPdf } from "@/lib/scheduling/job-report";

const localHm = (d: Date, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

describe("recurrence generator", () => {
  const rule = (p: Partial<RecurrenceRule>): RecurrenceRule => ({ freq: "weekly", weekdays: [], startDate: "2026-03-02", startMinute: 9 * 60, durationMinutes: 60, count: 4, timezone: "UTC", ...p });

  it("weekly on several weekdays with a count", () => {
    const occ = generateOccurrences(rule({ weekdays: [1, 3], count: 5 }));
    expect(occ.map((o) => o.date)).toEqual(["2026-03-02", "2026-03-04", "2026-03-09", "2026-03-11", "2026-03-16"]);
    expect(occ[0].end.getTime() - occ[0].start.getTime()).toBe(3_600_000);
  });

  it("fortnightly skips alternate weeks; until is inclusive", () => {
    const occ = generateOccurrences(rule({ freq: "fortnightly", weekdays: [1], count: null, untilDate: "2026-04-13" }));
    expect(occ.map((o) => o.date)).toEqual(["2026-03-02", "2026-03-16", "2026-03-30", "2026-04-13"]);
  });

  it("monthly clamps day 31 to the month end", () => {
    const occ = generateOccurrences(rule({ freq: "monthly", startDate: "2026-01-31", count: 3 }));
    expect(occ.map((o) => o.date)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
  });

  it("keeps the wall-clock time across a DST change (America/New_York, March 8 2026)", () => {
    const occ = generateOccurrences(rule({ startDate: "2026-03-02", weekdays: [1], count: 3, timezone: "America/New_York" }));
    expect(occ.map((o) => localHm(o.start, "America/New_York"))).toEqual(["09:00", "09:00", "09:00"]);
    // 14:00Z before the change (EST, -5), 13:00Z after (EDT, -4).
    expect(occ[0].start.toISOString()).toBe("2026-03-02T14:00:00.000Z");
    expect(occ[1].start.toISOString()).toBe("2026-03-09T13:00:00.000Z");
  });

  it("keeps the wall-clock time across the autumn change (Europe/London, October 25 2026)", () => {
    const occ = generateOccurrences(rule({ startDate: "2026-10-19", weekdays: [1], count: 2, timezone: "Europe/London", startMinute: 18 * 60 + 30 }));
    expect(occ.map((o) => localHm(o.start, "Europe/London"))).toEqual(["18:30", "18:30"]);
    expect(occ[1].start.getTime() - occ[0].start.getTime()).toBe(7 * 86_400_000 + 3_600_000);
  });

  it("rejects unbounded or malformed rules", () => {
    expect(validateRule(rule({ count: null, untilDate: null }))).toMatch(/count or an until/);
    expect(validateRule(rule({ startDate: "2026-02-30" }))).toMatch(/startDate/);
    expect(generateOccurrences(rule({ weekdays: [9] }))).toEqual([]);
  });
});

describe("waitlist promotion", () => {
  const now = new Date("2026-03-02T10:00:00Z");
  const e = (id: string, position: number, status: WaitlistLike["status"], exp: string | null = null): WaitlistLike => ({ id, position, status, offer_expires_at: exp });

  it("offers free seats in queue order and counts live offers as taken", () => {
    const plan = planPromotions([e("w3", 3, "waiting"), e("w1", 1, "offered", "2026-03-02T10:20:00Z"), e("w2", 2, "waiting")], 10, 8, now);
    expect(plan.expire).toEqual([]);
    expect(plan.offer).toEqual(["w2"]);
  });

  it("an expired offer frees its seat for the next person (chain)", () => {
    const entries = [e("w1", 1, "offered", "2026-03-02T09:59:00Z"), e("w2", 2, "waiting"), e("w3", 3, "waiting")];
    const first = planPromotions(entries, 10, 9, now);
    expect(first).toEqual({ expire: ["w1"], offer: ["w2"] });
    // Next tick: w1 expired, w2 now holds an offer that also lapses → w3.
    const second = planPromotions([e("w1", 1, "expired"), e("w2", 2, "offered", "2026-03-02T10:30:00Z"), e("w3", 3, "waiting")], 10, 9, new Date("2026-03-02T10:31:00Z"));
    expect(second).toEqual({ expire: ["w2"], offer: ["w3"] });
  });

  it("offers nothing while the class is full", () => {
    expect(planPromotions([e("w1", 1, "waiting")], 10, 10, now).offer).toEqual([]);
  });
});

describe("session pack selection", () => {
  const now = new Date("2026-03-02T00:00:00Z");
  it("prefers type-specific packs, then soonest expiry; skips empty/expired/other-type packs", () => {
    const packs = [
      { id: "any-late", booking_type_id: null, remaining: 3, expires_at: "2026-12-01T00:00:00Z" },
      { id: "yoga-late", booking_type_id: "yoga", remaining: 1, expires_at: "2026-09-01T00:00:00Z" },
      { id: "yoga-soon", booking_type_id: "yoga", remaining: 2, expires_at: "2026-04-01T00:00:00Z" },
      { id: "yoga-empty", booking_type_id: "yoga", remaining: 0, expires_at: null },
      { id: "yoga-expired", booking_type_id: "yoga", remaining: 5, expires_at: "2026-01-01T00:00:00Z" },
      { id: "pilates", booking_type_id: "pilates", remaining: 5, expires_at: null },
    ];
    expect(usablePacks(packs, "yoga", now).map((p) => p.id)).toEqual(["yoga-soon", "yoga-late", "any-late"]);
    expect(usablePacks(packs, "spin", now).map((p) => p.id)).toEqual(["any-late"]);
  });
});

describe("route ordering", () => {
  const stops = [
    { id: "far", lat: 51.6, lng: -0.1 },
    { id: "start", lat: 51.5, lng: -0.12 },
    { id: "mid", lat: 51.52, lng: -0.12 },
    { id: "nocoord", lat: null, lng: null },
    { id: "near", lat: 51.505, lng: -0.12 },
  ];
  it("greedy nearest neighbour from an origin, unlocated stops last", () => {
    const order = nearestNeighbourOrder(stops, { lat: 51.5, lng: -0.12 });
    expect(order).toEqual(["start", "near", "mid", "far", "nocoord"]);
    expect(routeDistanceKm(stops, order)).toBeLessThan(routeDistanceKm(stops, ["far", "start", "mid", "near"]));
  });
  it("starts from the first located stop without an origin", () => {
    expect(nearestNeighbourOrder(stops)[0]).toBe("far");
  });
  it("haversine is sane and manual order keeps unlisted ids", () => {
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111.19, 1);
    expect(applyManualOrder(["a", "b", "c", "d"], ["c", "x", "a", "c"])).toEqual(["c", "a", "b", "d"]);
  });
});

describe("jobs helpers", () => {
  it("status machine", () => {
    expect(canTransitionJob("scheduled", "en_route")).toBe(true);
    expect(canTransitionJob("on_site", "completed")).toBe(true);
    expect(canTransitionJob("completed", "invoiced")).toBe(true);
    expect(canTransitionJob("unscheduled", "completed")).toBe(false);
    expect(canTransitionJob("invoiced", "cancelled")).toBe(false);
  });
  it("checklist templates, required items and parts parsing", () => {
    const list = checklistFromTemplate([{ label: "Isolate power", required: true }, { label: " " }, { label: "Photo of meter" }]);
    expect(list.map((i) => i.id)).toEqual(["item-1", "item-2"]);
    expect(missingRequiredItems(list).map((i) => i.label)).toEqual(["Isolate power"]);
    expect(parseParts(JSON.stringify([{ product_id: "p", qty: 2 }, { product_id: "p", qty: 1 }, { product_id: "q", qty: 0 }, { qty: 3 }]))).toEqual([{ product_id: "p", qty: 3 }]);
  });
  it("labour minutes: explicit, on-site span, else scheduled span", () => {
    expect(labourMinutes({ labour_minutes: 45 })).toBe(45);
    expect(labourMinutes({ on_site_at: "2026-03-02T10:00:00Z", completed_at: "2026-03-02T11:30:00Z" })).toBe(90);
    expect(labourMinutes({ scheduled_start: "2026-03-02T10:00:00Z", scheduled_end: "2026-03-02T11:00:00Z" })).toBe(60);
  });
  it("ETA text", () => {
    const now = new Date("2026-03-02T10:00:00Z");
    expect(etaText("2026-03-02T10:40:00Z", now, "UTC")).toMatch(/about 40 minutes/);
    expect(etaText(null, now, "UTC")).toMatch(/on the way/);
    expect(etaText("2026-03-02T10:02:00Z", now, "UTC")).toMatch(/shortly/);
  });
  it("signature path: canvas strokes → safe SVG path → polylines", () => {
    const path = strokesToSvgPath([[[1, 2], [3.333, 4]], [[10, 10]]]);
    expect(path).toBe("M1 2 L3.3 4 M10 10 l0.1 0.1");
    expect(isSafeSvgPath(path)).toBe(true);
    expect(isSafeSvgPath('M0 0"/><script>')).toBe(false);
    expect(isSafeSvgPath("L1 1")).toBe(false);
    expect(pathToPolylines(path)).toEqual([[[1, 2], [3.3, 4]], [[10, 10], [10.1, 10.1]]]);
  });
  it("renders a job report PDF", () => {
    const bytes = renderJobReportPdf(
      {
        number: "JOB-000001", title: "Boiler service", description: "Annual service", customer: "Ana", address: "1 High St", technicians: ["Sam"],
        scheduled: "2026-03-02T10:00:00Z", enRouteAt: null, onSiteAt: "2026-03-02T10:05:00Z", completedAt: "2026-03-02T11:00:00Z", labourMinutes: 55,
        checklist: checklistFromTemplate([{ label: "Flue check", required: true }]), parts: [{ name: "Filter", qty: 1 }], photos: [{ file_name: "meter.jpg", item: "Flue check" }],
        signature: { name: "Ana", svg_path: "M0 0 L10 10", signed_at: "2026-03-02T11:00:00Z", ip: null, typed: false }, timezone: "UTC",
      },
      { brand_name: "Acme" }
    );
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");
  });
});
