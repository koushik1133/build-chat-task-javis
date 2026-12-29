import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
const queryOne = vi.fn();
const uploadAttachment = vi.fn();
const deleteAttachment = vi.fn();
vi.mock("@/lib/dsql", () => ({ query: (...a: unknown[]) => query(...a), queryOne: (...a: unknown[]) => queryOne(...a) }));
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn(async () => null) }));
vi.mock("@/lib/attachments/store", () => ({
  uploadAttachment: (...a: unknown[]) => uploadAttachment(...a),
  deleteAttachment: (...a: unknown[]) => deleteAttachment(...a),
  openAttachment: vi.fn(),
}));

import { uploadEmployeeDoc } from "../documents";

const meta = { staff_id: "s1", kind: "other" as const, title: "ID scan", employee_visible: false, expires_on: null };
const upload = () => uploadEmployeeDoc("org", meta, { name: "id.pdf", type: "application/pdf", bytes: Buffer.from("x") }, { userId: "boss", role: "owner" });

describe("uploadEmployeeDoc", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryOne.mockResolvedValue({ id: "s1" });
    uploadAttachment.mockResolvedValue({ id: "att1" });
    deleteAttachment.mockResolvedValue(true);
  });

  it("removes the stored file when its document entry cannot be saved", async () => {
    query.mockRejectedValue(new Error("insert failed"));
    await expect(upload()).rejects.toThrow("insert failed");
    expect(deleteAttachment).toHaveBeenCalledWith("org", "att1", "boss");
  });

  it("reports the first problem even when the file cannot be removed either", async () => {
    query.mockRejectedValue(new Error("insert failed"));
    deleteAttachment.mockRejectedValue(new Error("storage down"));
    await expect(upload()).rejects.toThrow("insert failed");
  });
});
