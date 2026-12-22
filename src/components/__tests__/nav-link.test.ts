/** Menu links prefetch when pointed at or focused, never just for being on screen. */
import { readFileSync } from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ prefetch: vi.fn(), link: null as null | Record<string, unknown> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: h.prefetch }) }));
vi.mock("next/link", () => ({
  default: (props: Record<string, unknown>) => {
    h.link = props;
    return null;
  },
}));

import { NavLink } from "@/components/nav-link";

it("turns off viewport prefetch and prefetches on hover and focus", () => {
  renderToStaticMarkup(React.createElement(NavLink, { href: "/crm" }, "CRM"));
  const link = h.link as { prefetch: boolean; onMouseEnter: (e: unknown) => void; onFocus: (e: unknown) => void };
  expect(link.prefetch).toBe(false);
  expect(h.prefetch).not.toHaveBeenCalled();
  link.onMouseEnter({});
  link.onFocus({});
  expect(h.prefetch.mock.calls).toEqual([["/crm", { kind: "auto" }], ["/crm", { kind: "auto" }]]);
});

it("is the only kind of link the app shell uses", () => {
  for (const file of ["sidebar", "nav-group", "pinned-nav", "global-notification-bell", "notification-bell", "app-shell"]) {
    expect(readFileSync(`src/components/${file}.tsx`, "utf8"), file).not.toMatch(/from "next\/link"/);
  }
});
