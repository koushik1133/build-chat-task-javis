"use client";

import { createElement, forwardRef, type ComponentProps, type FocusEvent, type MouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";

type NavLinkProps = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & { href: string };

/**
 * A menu link that prefetches when someone points at it or focuses it, not merely because it is on screen: the menu has
 * dozens of links, and each prefetch is a server request.
 */
export const NavLink = forwardRef<HTMLAnchorElement, NavLinkProps>(function NavLink({ href, onMouseEnter, onFocus, ...rest }, ref) {
  const router = useRouter();
  // "auto" is what <Link> itself would have fetched; router.prefetch on its own would render the whole page.
  const warm = () => router.prefetch(href, { kind: "auto" as PrefetchKind });
  return createElement(Link, {
    ...rest,
    ref,
    href,
    prefetch: false,
    onMouseEnter: (e: MouseEvent<HTMLAnchorElement>) => {
      onMouseEnter?.(e);
      warm();
    },
    onFocus: (e: FocusEvent<HTMLAnchorElement>) => {
      onFocus?.(e);
      warm();
    },
  });
});
