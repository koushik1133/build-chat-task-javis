"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { SIGN_UP } from "./content";
import { LiquidGlass } from "./liquid-glass";
import { BrandMark } from "./liquid-logo";

const LINKS = [
  { href: "/services", label: "Services" },
  { href: "/for", label: "By business" },
  { href: "/how-it-connects", label: "How it connects" },
  { href: "/pricing", label: "Pricing" },
];

export function LandingNav() {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const here = (href: string) => (path === href || path.startsWith(`${href}/`) ? ("page" as const) : undefined);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.current?.querySelector<HTMLElement>("a")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="sticky top-3 z-40 px-4">
      <LiquidGlass as="header" radius={20} className="mx-auto flex max-w-3xl items-center justify-between gap-4 p-2 ps-4">
        <Link href="/" className="flex min-h-11 items-center gap-2 text-base font-semibold"><BrandMark /> KernelHub</Link>
        <nav aria-label="Main" className="hidden items-center gap-6 text-sm font-medium md:flex">
          {LINKS.map((l) => <Link key={l.href} href={l.href} aria-current={here(l.href)} className="inline-flex min-h-11 items-center underline-offset-4 hover:underline aria-[current=page]:underline">{l.label}</Link>)}
        </nav>
        <div className="flex items-center gap-2">
          <Link href="/login" className="hidden min-h-11 items-center px-3 text-sm font-semibold underline-offset-4 hover:underline sm:flex">Sign in</Link>
          <Link href={SIGN_UP} className="hidden min-h-11 items-center rounded-xl bg-[color:var(--ink)] px-4 text-sm font-semibold text-[color:var(--sheet)] transition-transform duration-300 hover:-translate-y-0.5 motion-reduce:transform-none md:flex">Start free trial</Link>
          <button ref={toggle} type="button" aria-expanded={open} aria-controls="landing-menu" aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen((v) => !v)} className="relative grid h-11 w-11 place-items-center rounded-xl md:hidden">
            <span aria-hidden="true" className={`absolute h-0.5 w-5 rounded bg-current transition-transform duration-500 [transition-timing-function:var(--curve)] motion-reduce:transition-none ${open ? "rotate-45" : "-translate-y-1"}`} />
            <span aria-hidden="true" className={`absolute h-0.5 w-5 rounded bg-current transition-transform duration-500 [transition-timing-function:var(--curve)] motion-reduce:transition-none ${open ? "-rotate-45" : "translate-y-1"}`} />
          </button>
        </div>
      </LiquidGlass>
      {open && (
        <div ref={panel} id="landing-menu" className="fixed inset-0 -z-10 flex flex-col gap-2 overflow-y-auto bg-[color:var(--paper)] px-6 pb-8 pt-24 md:hidden">
          <nav aria-label="Main" className="flex flex-col gap-2">
            {LINKS.map((l) => <Link key={l.href} href={l.href} aria-current={here(l.href)} onClick={() => setOpen(false)} className="kh-swap flex min-h-12 items-center text-2xl font-semibold">{l.label}</Link>)}
            <Link href="/login" onClick={() => setOpen(false)} className="kh-swap flex min-h-12 items-center text-2xl font-semibold">Sign in</Link>
          </nav>
          <Link href={SIGN_UP} className="kh-cta mt-6">Start free trial</Link>
        </div>
      )}
    </div>
  );
}
