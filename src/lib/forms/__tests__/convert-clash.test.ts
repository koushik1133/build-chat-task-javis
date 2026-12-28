import { describe, expect, it, vi } from "vitest";

/** On the live database the second of two clicks at once is refused and must be tried again, not shown as a failure. */
const db = vi.hoisted(() => ({ query: vi.fn(async () => []), queryOne: vi.fn<(sql: string, values?: unknown[]) => Promise<unknown>>() }));
vi.mock("@/lib/dsql", async (load) => ({ ...(await load<typeof import("@/lib/dsql")>()), ...db }));
vi.mock("../store", () => ({ getForm: vi.fn(async () => ({ definition: { steps: [{ fields: [{ key: "name", type: "text", label: "Name", contact_role: "full_name" }] }] } })) }));
vi.mock("../submit", () => ({ intakeContact: vi.fn(async () => null) }));
const crm = vi.hoisted(() => ({
  createContact: vi.fn(async () => ({ id: "mine" })),
  getContact: vi.fn(async (_d: string, id: string) => ({ id, full_name: "Sam", lifecycle: "customer" })),
  updateContact: vi.fn(),
}));
vi.mock("@/lib/crm/contacts", () => crm);

import { contactForSubmission } from "../convert";
import type { SubmissionDTO } from "../types";

const sub = { id: "s1", form_id: "f1", contact_id: null, contact_name: null, answers: { name: "Sam" } } as unknown as SubmissionDTO;

describe("two clicks on the same answer at once", () => {
  it("keeps the first record and drops the one the second click made", async () => {
    const clash = Object.assign(new Error("change conflicts with another transaction (OC000)"), { code: "40001" });
    db.queryOne.mockRejectedValueOnce(clash).mockResolvedValueOnce(null).mockResolvedValueOnce({ contact_id: "theirs" });
    const out = await contactForSubmission("d", sub, "customer");
    expect(out).toMatchObject({ created: false, contact: { id: "theirs" } });
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining("DELETE FROM crm_contacts"), ["mine", "d"]);
  });
});
