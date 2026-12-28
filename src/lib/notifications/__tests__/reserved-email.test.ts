import { describe, expect, it } from "vitest";
import { isReservedEmail } from "../channels";

describe("isReservedEmail", () => {
  it.each(["a@example.com", "a@shop.example.com", "A@EXAMPLE.ORG", "a@x.test", "a@b.invalid", "a@me.localhost", "Ana <a@costa.example>"])("holds back %s", (a) => {
    expect(isReservedEmail(a)).toBe(true);
  });
  it.each(["a@notexample.com", "a@example.com.au", "a@contest.com", "example.com@gmail.com", "a@test.io"])("sends to %s", (a) => {
    expect(isReservedEmail(a)).toBe(false);
  });
});
