/** GET /api/auth/session must agree with every other route about who is signed in. */
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ requireUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ requireUser: mocks.requireUser }));

import { GET } from "@/app/api/auth/session/route";

describe("GET /api/auth/session", () => {
  it("says yes for a live sign-in, one that still owes its second step included", async () => {
    mocks.requireUser.mockResolvedValue({ user: { id: "u1", email: "a@b.test" } });
    expect(await (await GET()).json()).toEqual({ authenticated: true, email: "a@b.test" });
    expect(mocks.requireUser).toHaveBeenLastCalledWith({ allowPendingTwoStep: true });
  });

  it("says no for a signed-out device, whose token the auth server would still accept", async () => {
    // What requireUser throws for a session signed out from the device list.
    mocks.requireUser.mockRejectedValue(new Error("UNAUTHORIZED"));
    expect(await (await GET()).json()).toEqual({ authenticated: false, email: null });
  });
});
