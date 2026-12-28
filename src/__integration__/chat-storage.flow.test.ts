import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteMessages, getMessages, getPageViews, putMessage, putPageView } from "@/lib/dynamodb";

/** Chat messages and website visits without AWS: only DATABASE_URL is set, and it points at the local test database. */
describe.skipIf(process.env.DB_INTEGRATION !== "1")("chat messages and visits in the main database", () => {
  beforeAll(() => {
    const e = process.env;
    vi.stubEnv("DATABASE_URL", `postgresql://${e.DB_USER || "postgres"}:${encodeURIComponent(e.DB_PASSWORD || "")}@127.0.0.1:5432/${e.DB_NAME || "postgres"}`);
  });
  afterAll(() => vi.unstubAllEnvs());

  const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s, 5)).toISOString();

  it("returns the newest messages, oldest first, for that chat only, and a repeat is saved once", async () => {
    const chatId = randomUUID();
    const other = randomUUID();
    const msgs = [1, 2, 3].map((s) => ({ msgId: randomUUID(), chatId, userId: "u1", role: "user" as const, content: `m${s} \u0000é`, createdAt: at(s) }));
    for (const m of [msgs[2], msgs[0], msgs[1], msgs[1]]) await putMessage(m);
    await putMessage({ ...msgs[0], msgId: randomUUID(), chatId: other });

    expect(await getMessages(chatId, 2)).toEqual([msgs[1], msgs[2]].map((m) => ({ ...m, content: m.content.replace("\u0000", "") })));
    await deleteMessages(chatId);
    expect(await getMessages(chatId)).toEqual([]);
    expect(await getMessages(other)).toHaveLength(1);
  });

  it("returns the newest visits first", async () => {
    const siteId = randomUUID();
    for (const s of [1, 3, 2]) await putPageView({ evtId: randomUUID(), siteId, path: `/p${s}`, userAgent: "x".repeat(9000), createdAt: at(s) });
    const views = await getPageViews(siteId, 2);
    expect(views.map((v) => v.path)).toEqual(["/p3", "/p2"]);
    expect(views[0].userAgent).toHaveLength(2000);
  });
});
