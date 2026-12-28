import { expect, it } from "vitest";
import { llmErrorResponse } from "@/lib/llm-response";
import { LlmRateLimitedError } from "@/lib/llm/limits";
import { aiErrorText } from "@/lib/llm/error-text";

it("shows why an AI request was refused, and nothing technical", async () => {
  expect(await aiErrorText(llmErrorResponse(new LlmRateLimitedError(Date.now() + 5000))!, "Try again.")).toMatch(/made a lot of AI requests/);
  expect(await aiErrorText(Response.json({ error: "Internal Server Error" }, { status: 500 }), "Try again.")).toBe("Try again.");
  expect(await aiErrorText(Response.json({ error: "two_step_required", code: "two_step_required", detail: "Finish signing in." }, { status: 403 }), "Try again.")).toBe("Finish signing in.");
  expect(await aiErrorText(new Response("<html>", { status: 502 }), "Try again.")).toBe("Try again.");
});
