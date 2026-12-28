import { beforeEach, describe, expect, it, vi } from "vitest";

/** Reviews and READMEs read a repository whose name a stranger typed, so they may only ever open public ones. */
vi.mock("@/lib/auth/scope", () => ({ requireScope: vi.fn(async () => ({ dataId: "ws1", userId: "u1" })), scopeErrorResponse: () => null }));
const complete = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<string>>(async () => "looks fine"));
vi.mock("@/lib/llm", () => ({ complete }));

const github = vi.hoisted(() => ({ visibility: "public" as "public" | "private" | "flagged", calls: [] as { token: boolean; what: string }[] }));
vi.mock("@octokit/rest", () => ({
  Octokit: class {
    token: boolean;
    constructor(o?: { auth?: string }) {
      this.token = Boolean(o?.auth);
    }
    seen(what: string) {
      github.calls.push({ token: this.token, what });
      if (github.visibility === "private" && !this.token) throw Object.assign(new Error("Not Found"), { status: 404 });
    }
    repos = {
      get: async () => {
        this.seen("meta");
        return { data: { name: "r", description: "d", default_branch: "main", language: "TS", stargazers_count: 1, private: github.visibility !== "public" } };
      },
      getContent: async () => {
        this.seen("file");
        return { data: { type: "file", content: Buffer.from("code").toString("base64") } };
      },
    };
    git = {
      getRef: async () => (this.seen("ref"), { data: { object: { sha: "s" } } }),
      getTree: async () => (this.seen("tree"), { data: { tree: [{ type: "blob", path: "a.ts", size: 10 }] } }),
    };
  },
}));

import { POST as readme } from "@/app/api/github/readme/route";
import { POST as review } from "@/app/api/github/review/route";
import { getFile, parseRepoUrl } from "@/lib/github";

const post = (route: typeof review, repoUrl: string) => route(new Request("https://x.test", { method: "POST", body: JSON.stringify({ repoUrl }) }));

beforeEach(() => {
  vi.stubEnv("GITHUB_TOKEN", "platform-token");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  github.calls.length = 0;
  github.visibility = "public";
});

describe("the platform's GitHub token", () => {
  it.each([["review", review], ["readme", readme]] as const)("%s refuses a private repository without using it", async (_name, route) => {
    for (const visibility of ["private", "flagged"] as const) {
      github.visibility = visibility;
      const res = await post(route, `operator/secret-${visibility}`);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).not.toContain("a.ts");
    }
    expect(github.calls).toEqual([{ token: false, what: "meta" }, { token: false, what: "meta" }]);
    expect(complete).not.toHaveBeenCalled();
  });

  it("is used for the files of a repository anyone can see, and the workspace pays", async () => {
    expect((await post(review, "someone/open")).status).toBe(200);
    expect(github.calls[0]).toEqual({ token: false, what: "meta" });
    expect(github.calls.slice(1).every((c) => c.token)).toBe(true);
    expect(complete.mock.calls[0][0]).toBe("ws1");
  });

  it("is not used for a repository nobody has checked, or that has since gone private", async () => {
    await getFile("someone", "unchecked", "a.ts");
    expect(github.calls).toEqual([{ token: false, what: "file" }]);
    await post(review, "someone/flips");
    github.visibility = "private";
    await post(review, "someone/flips");
    github.calls.length = 0;
    await expect(getFile("Someone", "flips", "a.ts")).rejects.toThrow();
    expect(github.calls).toEqual([{ token: false, what: "file" }]);
  });

  it("cannot be steered to another GitHub address", () => {
    expect(parseRepoUrl("../user")).toBeNull();
    expect(parseRepoUrl("https://github.com/a/..")).toBeNull();
    expect(parseRepoUrl("https://github.com/a/b.git")).toEqual({ owner: "a", repo: "b" });
  });
});
