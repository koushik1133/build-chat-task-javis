import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row { id: string; request_hash: string; status: string; response_json: string | null; created_at: string }
const store = vi.hoisted(() => new Map<string, Row>());
vi.mock("@/lib/dsql", () => ({
  queryOne: vi.fn(async (_sql: string, [user, key]: string[]) => store.get(`${user}|${key}`) ?? null),
  query: vi.fn(async (sql: string, p: string[]) => {
    const k = `${p[0]}|${p[1]}`;
    if (sql.startsWith("INSERT")) {
      if (store.has(k)) throw new Error("duplicate key");
      store.set(k, { id: k, request_hash: p[2], status: "pending", response_json: null, created_at: new Date().toISOString() });
    } else if (sql.startsWith("UPDATE")) Object.assign(store.get(k) as Row, { status: "completed", response_json: p[2] });
    else store.delete(k);
    return [];
  }),
}));

import { refundOnRequestKey } from "@/lib/money/refund-request";

const fail = (e: unknown) => NextResponse.json(e instanceof Error && e.message === "db" ? { error: "internal_error" } : { error: "bad_request", detail: (e as Error).message }, { status: e instanceof Error && e.message === "db" ? 500 : 400 });
const opts = { dataId: "org1", requestKey: "key-12345678", target: "invoice:i1", input: { amount_minor: 100 }, fail };

beforeEach(() => store.clear());

describe("a refund request key", () => {
  it("an error after the money moved keeps the key: the retry gets the same answer and nothing runs again", async () => {
    const run = vi.fn(async (sent: () => void): Promise<{ status: number; body: unknown }> => {
      sent();
      throw new Error("db");
    });
    const first = await refundOnRequestKey(opts, run);
    const again = await refundOnRequestKey(opts, run);
    expect(run).toHaveBeenCalledTimes(1);
    expect([first.status, again.status]).toEqual([409, 409]);
    expect(await again.json()).toEqual(await first.json());
  });

  it("an error before any money moved frees the key", async () => {
    const run = vi.fn(async (): Promise<{ status: number; body: unknown }> => ({ status: 201, body: { ok: true } }));
    run.mockRejectedValueOnce(new Error("provider refused"));
    await expect(refundOnRequestKey(opts, run)).rejects.toThrow("provider refused");
    expect((await refundOnRequestKey(opts, run)).status).toBe(201);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("a try still running is not started again", async () => {
    let finish!: () => void;
    const run = vi.fn(() => new Promise<{ status: number; body: unknown }>((r) => { finish = () => r({ status: 201, body: {} }); }));
    const slow = refundOnRequestKey(opts, run);
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    const second = await refundOnRequestKey(opts, run);
    expect(await second.json()).toMatchObject({ error: "refund_in_progress" });
    finish();
    expect((await slow).status).toBe(201);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

/** Screens cannot be rendered here: each refund dialog must make its key once and send it. */
describe("refund screens send one key per opened dialog", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  it.each([
    "src/components/billing/credit-notes.tsx",
    "src/app/(app)/orders/page.tsx",
    "src/components/shipping/returns-tab.tsx",
    "src/components/property/leasing-tab.tsx",
  ])("%s", (file) => {
    const src = read(file);
    expect(src).toContain("const [requestKey] = useState(() => crypto.randomUUID());");
    expect(src).toContain("request_key: requestKey");
  });

  it("the held-deposit dialog keeps its key across tries", () => {
    const src = read("src/components/payment-plans/plans-tab.tsx");
    expect(src).toContain("const requestKey = crypto.randomUUID();\n                        setAsk({ title: \"Refund deposit\"");
    expect(src).toContain('action: "refund", amount_minor: v.amount, reason: v.reason, request_key: requestKey');
  });

  it("the return dialog stays open until the refund worked", () => {
    expect(read("src/components/shipping/returns-tab.tsx")).toContain('const failed = await post("refund", b, "Return resolved."); if (!failed) setDlg(null);');
  });
});
