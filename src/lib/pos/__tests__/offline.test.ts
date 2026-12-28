import { describe, expect, it } from "vitest";
import { enqueueSale, listQueued, newClientUuid, offlineAllowed, pendingCount, syncQueued } from "../offline";

describe("offline queue (no IndexedDB: memory fallback)", () => {
  it("only cash / external tenders may be queued", () => {
    expect(offlineAllowed([{ method: "cash" }, { method: "external" }])).toBe(true);
    expect(offlineAllowed([{ method: "cash" }, { method: "card" }])).toBe(false);
    expect(offlineAllowed([])).toBe(false);
  });
  it("makes v4 uuids", () => {
    expect(newClientUuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  it("queues, keeps refused sales with their error and drops synced ones", async () => {
    await enqueueSale("a", { register_id: "r" });
    await enqueueSale("b", { register_id: "r" });
    expect(await pendingCount()).toBe(2);
    const seen: string[] = [];
    const r = await syncQueued(async (p) => {
      seen.push(String(p.client_uuid));
      return p.client_uuid === "a" ? { ok: true, status: 201 } : { ok: false, status: 409, error: "no_session" };
    });
    expect(seen).toEqual(["a", "b"]);
    expect(r).toMatchObject({ synced: 1, failed: 1, remaining: 1 });
    const left = await listQueued();
    expect(left[0]).toMatchObject({ client_uuid: "b", attempts: 1, last_error: "no_session" });
    expect(typeof left[0].payload.offline_at).toBe("string");
  });
  it("a network error stops the run and keeps everything", async () => {
    const r = await syncQueued(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(r.synced).toBe(0);
    expect(r.remaining).toBe(1);
  });
});
