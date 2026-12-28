import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cardChargeRequest, RepeatChargeError } from "../card-charge";

const values = { kind: "other", amount: 1500, reason: "agreed fee" };

describe("saved-card Charge dialog", () => {
  it("keeps one request key for every try from the same dialog, and a new dialog gets a new one", async () => {
    const sent: Array<Record<string, unknown>> = [];
    let lost = true;
    const send = async (body: Record<string, unknown>) => {
      sent.push(body);
      if (lost) {
        lost = false;
        throw new TypeError("Failed to fetch");
      }
      return { charge: { status: "succeeded" } };
    };

    const dialog = cardChargeRequest(send);
    await expect(dialog(values)).rejects.toThrow("Failed to fetch");
    expect(await dialog(values)).toBe("Card charged.");
    await cardChargeRequest(send)(values);

    expect(sent[0]).toMatchObject({ action: "charge", kind: "other", amount_minor: 1500, reason: "agreed fee" });
    expect(String(sent[0].request_key).length).toBeGreaterThanOrEqual(8);
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(sent[2].request_key).not.toBe(sent[0].request_key);
  });

  it("asks about the same charge when the dialog is closed and opened again after a lost answer", async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) });
    const sent: string[] = [];
    let answer: () => Promise<{ charge?: { status?: string } }> = async () => { throw new TypeError("Failed to fetch"); };
    const send = async (body: Record<string, unknown>) => { sent.push(String(body.request_key)); return answer(); };
    const open = (card: string) => cardChargeRequest(send, undefined, card);

    await expect(open("card-a")(values)).rejects.toThrow("Failed to fetch");
    // Another customer's card is a different charge.
    await expect(open("card-b")(values)).rejects.toThrow("Failed to fetch");
    expect(sent[1]).not.toBe(sent[0]);
    answer = async () => ({ charge: { status: "claimed" } });
    await open("card-a")(values);
    answer = async () => ({ charge: { status: "succeeded" } });
    expect(await open("card-a")(values)).toContain("not charged twice");
    expect(sent.slice(2)).toEqual([sent[0], sent[0]]);
    // The server has confirmed it, so the next dialog is a new charge.
    expect(await open("card-a")(values)).toBe("Card charged.");
    expect(sent[4]).not.toBe(sent[0]);
    vi.unstubAllGlobals();
  });

  it("starts again after the server has said no to the key", async () => {
    const sent: string[] = [];
    for (const [card, message] of [["card-c", "Request failed (402)"], ["card-d", "A charge of $15.00 was already sent from this window. Close it and check the list before charging again."]]) {
      sent.length = 0;
      const send = async (body: Record<string, unknown>): Promise<{ charge?: { status?: string } }> => { sent.push(String(body.request_key)); throw new Error(message); };
      await expect(cardChargeRequest(send, undefined, card)(values)).rejects.toThrow();
      await expect(cardChargeRequest(send, undefined, card)(values)).rejects.toThrow();
      expect(sent[1]).not.toBe(sent[0]);
    }
  });

  it("does not say the card was charged while the provider has not answered", async () => {
    expect(await cardChargeRequest(async () => ({ charge: { status: "claimed" } }))(values)).toContain("not confirmed yet");
  });

  it("asks before charging the same fee again, then confirms the charge it was shown", async () => {
    const sent: Array<Record<string, unknown>> = [];
    const send = async (body: Record<string, unknown>) => {
      sent.push(body);
      if (body.confirm_repeat_of !== "c1") throw Object.assign(new Error("already"), { data: { error: "repeat_charge", previous: { id: "c1", created_at: "2026-01-02T10:00:00.000Z" } } });
      return { charge: { status: "succeeded" } };
    };
    const dialog = cardChargeRequest(send, undefined, "card-r");
    const asked = await dialog(values).catch((e: unknown) => e);
    expect(asked).toBeInstanceOf(RepeatChargeError);
    expect(asked).toMatchObject({ previousId: "c1", chargedAt: "2026-01-02T10:00:00.000Z" });
    expect(await dialog({ ...values, confirmRepeatOf: "c1" })).toBe("Card charged.");
    expect(sent[1]).toMatchObject({ confirm_repeat_of: "c1", request_key: sent[0].request_key });
    expect(sent[0]).not.toHaveProperty("confirm_repeat_of");
  });

  it("is what the Charge button builds when the dialog opens", () => {
    const tab = readFileSync(join(process.cwd(), "src/components/payment-plans/plans-tab.tsx"), "utf8");
    // Called in the button's handler, not inside `run`: there it would make a new key on every try.
    expect(tab).toMatch(/run: cardChargeRequest\(/);
    expect(tab).toMatch(/undefined, m\.id\)/);
    expect(tab).not.toMatch(/action: "charge"/);
  });
});
