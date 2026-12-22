import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cardChargeRequest } from "../card-charge";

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

  it("does not say the card was charged while the provider has not answered", async () => {
    expect(await cardChargeRequest(async () => ({ charge: { status: "claimed" } }))(values)).toContain("not confirmed yet");
  });

  it("is what the Charge button builds when the dialog opens", () => {
    const tab = readFileSync(join(process.cwd(), "src/components/payment-plans/plans-tab.tsx"), "utf8");
    // Called in the button's handler, not inside `run`: there it would make a new key on every try.
    expect(tab).toMatch(/run: cardChargeRequest\(/);
    expect(tab).not.toMatch(/action: "charge"/);
  });
});
