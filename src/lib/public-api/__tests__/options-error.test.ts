import { describe, expect, it } from "vitest";
import { OptionsError } from "@/lib/inventory/variants";
import { errorToResponse } from "../envelope";

describe("public API: products with options", () => {
  it("answers a refused change with the reason, not a server error", async () => {
    for (const reason of ['"Shirt" comes in options. Choose which one first.', "This is one choice of a product with options. Change that on the main product."]) {
      const res = errorToResponse(new OptionsError(reason));
      expect(res.status).toBe(422);
      expect(JSON.stringify(await res.json())).toContain("options");
    }
  });

  it("still says not found for a product that is gone", () => {
    expect(errorToResponse(new OptionsError("Product not found")).status).toBe(404);
  });
});
