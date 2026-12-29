import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: vi.fn(), replace: vi.fn() }), usePathname: () => "/chat/c1" }));

import { ChatRow, deleteChat } from "../sidebar-chats";
import { getShell, refreshChats } from "@/lib/nav/shell-store";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
let stored: Array<{ id: string; title: string; updated_at: string }>;
let status = 200;

beforeEach(() => {
  status = 200;
  stored = [A, B].map((id) => ({ id, title: `Chat ${id[0]}`, updated_at: "2026-12-20T10:00:00Z" }));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") {
      if (status === 200) stored = stored.filter((c) => !url.endsWith(c.id));
      return new Response("{}", { status });
    }
    return Response.json({ chats: stored });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const row = (canDelete: boolean) => renderToStaticMarkup(React.createElement(ChatRow, { chat: { id: A, title: "Refund for Ana", updated_at: "2026-12-20T10:00:00Z" }, active: false, canDelete, busy: false, onDelete: () => undefined }));

it("a deleted chat leaves the list", async () => {
  await refreshChats();
  expect(getShell().chats.map((c) => c.id)).toEqual([A, B]);
  expect(await deleteChat(A)).toBeNull();
  expect(getShell().chats.map((c) => c.id)).toEqual([B]);
});

it("treats a chat that is already gone as deleted, and explains a refusal", async () => {
  status = 404;
  expect(await deleteChat(A)).toBeNull();
  status = 403;
  expect(await deleteChat(A)).toBe("You do not have permission to delete chats.");
});

it("puts the delete button beside the link, named after the chat, and only for people who can edit", () => {
  const html = row(true);
  expect(html).toContain('aria-label="Delete chat Refund for Ana"');
  expect(html.indexOf("</a>")).toBeLessThan(html.indexOf("<button"));
  expect(row(false)).not.toContain("<button");
});
