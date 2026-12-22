/**
 * The shell asks for its data in one place (`lib/nav/shell-store`, whose counts are tested there). These hold the
 * screens to it, so no component quietly goes back to asking for itself or to a fast timer.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const source = (file: string) => readFileSync(`src/${file}.tsx`, "utf8");
const SHELL = ["sidebar", "nav-group", "pinned-nav", "app-shell", "global-notification-bell", "notification-bell"].map((f) => `components/${f}`);

it("has no shell component reading the menu, workspaces, pins, chats or counts for itself", () => {
  for (const file of SHELL) {
    const code = source(file);
    expect(code, file).not.toMatch(/\/api\/(nav\/menu|favorites|chats|approvals|notifications\/(feed|outbox\?))/);
    // Switching workspace is a POST the sidebar still makes; listing them is the shell's one request.
    expect(code, file).not.toMatch(/["'`]\/api\/orgs["'`?]/);
    expect(code, file).not.toContain("setInterval");
  }
});

it("tells the shell when pins, chats or notifications change elsewhere", () => {
  expect(source("components/command-palette-body")).toContain("dispatchEvent(new Event(FAVORITES_CHANGED_EVENT))");
  expect(source("components/chat-window")).toContain("dispatchEvent(new Event(CHATS_CHANGED_EVENT))");
  expect(source("app/(app)/inbox/page")).toContain("if (r.ok) void refreshFeed(true);");
});

it("forgets the shell when the signed-in layout goes away", () => {
  expect(source("components/app-shell")).toContain("useEffect(() => forgetShell, []);");
});
