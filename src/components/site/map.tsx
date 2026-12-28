"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { GROUPS, LINKS, SERVICES, handsTo, receivesFrom, serviceBySlug } from "./services";

interface Path { id: string; d: string; out: boolean }

/** Every service in the order a customer meets it. Choosing one lights the threads that run through it. */
export function ServiceMap({ start = "jobs" }: { start?: string }) {
  const [pick, setPick] = useState(start);
  const [paths, setPaths] = useState<Path[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const board = useRef<HTMLDivElement>(null);
  const result = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLButtonElement>());
  const service = serviceBySlug(pick);
  const related = new Set(LINKS.flatMap((l) => (l.from === pick ? [l.to] : l.to === pick ? [l.from] : [])));

  const draw = useCallback(() => {
    const b = board.current?.getBoundingClientRect();
    if (!b) return;
    setSize({ w: b.width, h: b.height });
    const out: Path[] = [];
    for (const l of LINKS) {
      if (l.from !== pick && l.to !== pick) continue;
      const a = nodes.current.get(l.from)?.getBoundingClientRect();
      const z = nodes.current.get(l.to)?.getBoundingClientRect();
      if (!a || !z) continue;
      const same = Math.abs(a.left - z.left) < 4;
      const forward = z.left > a.left;
      const x1 = (same || forward ? a.right : a.left) - b.left;
      const x2 = (same ? z.right : forward ? z.left : z.right) - b.left;
      const y1 = a.top + a.height / 2 - b.top;
      const y2 = z.top + z.height / 2 - b.top;
      const bend = same ? 26 : Math.max(24, Math.abs(x2 - x1) * 0.45);
      const c1 = same || forward ? x1 + bend : x1 - bend;
      const c2 = same ? x2 + bend : forward ? x2 - bend : x2 + bend;
      out.push({ id: `${l.from}-${l.to}`, d: `M${x1} ${y1} C${c1} ${y1} ${c2} ${y2} ${x2} ${y2}`, out: l.from === pick });
    }
    setPaths(out);
  }, [pick]);

  const choose = (slug: string) => {
    setPick(slug);
    // On phones the answer sits below a long list, so bring it into view.
    if (window.matchMedia("(max-width: 1023px)").matches) {
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      requestAnimationFrame(() => result.current?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" }));
    }
  };

  useEffect(() => {
    draw();
    const el = board.current;
    if (!el) return;
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    return () => ro.disconnect();
  }, [draw]);

  return (
    <div className="kh-wrap max-w-[88rem]">
      <label className="mb-6 block text-sm font-semibold lg:hidden">
        Choose a service
        <select value={pick} onChange={(e) => choose(e.target.value)} className="mt-2 block min-h-12 w-full rounded-xl border border-[color:var(--line)] bg-[color:var(--sheet)] px-4 text-base font-medium">
          {GROUPS.map((g) => <optgroup key={g.id} label={g.name}>{SERVICES.filter((x) => x.group === g.id).map((x) => <option key={x.slug} value={x.slug}>{x.name}</option>)}</optgroup>)}
        </select>
      </label>
      <div ref={board} className="relative hidden gap-6 lg:grid lg:grid-cols-7 lg:gap-x-5">
        <svg aria-hidden="true" width={size.w} height={size.h} className="pointer-events-none absolute inset-0 hidden lg:block">
          {paths.map((p) => <path key={p.id} d={p.d} fill="none" stroke={p.out ? "var(--thread)" : "var(--lake)"} strokeWidth="2.5" strokeLinecap="round" strokeDasharray={p.out ? undefined : "2 6"} />)}
        </svg>
        {GROUPS.map((g) => (
          <div key={g.id}>
            <p className="text-base font-semibold">{g.name}</p>
            <p className="text-sm text-[color:var(--ink-soft)]">{g.line}</p>
            <ul className="mt-3 space-y-2">
              {SERVICES.filter((x) => x.group === g.id).map((x) => {
                const on = x.slug === pick;
                const near = related.has(x.slug);
                return (
                  <li key={x.slug}>
                    <button type="button" aria-pressed={on} ref={(n) => { if (n) nodes.current.set(x.slug, n); else nodes.current.delete(x.slug); }} onClick={() => choose(x.slug)} className={`relative z-10 min-h-11 w-full rounded-xl border px-3 py-2 text-start text-sm font-medium transition-colors duration-300 ${on ? "border-[color:var(--thread)] bg-[color:var(--thread)] text-[color:var(--on-thread)]" : near ? "border-[color:var(--thread)] bg-[color:var(--sheet)]" : "border-[color:var(--line)] bg-[color:var(--paper)] hover:bg-[color:var(--sheet)]"}`}>
                      {x.name}
                      {near && <span className="sr-only">, connected</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-6 hidden gap-6 text-sm text-[color:var(--ink-soft)] lg:flex">
        <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="h-0.5 w-8 bg-[color:var(--thread)]" /> Hands on</span>
        <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="w-8 border-t-2 border-dotted border-[color:var(--lake)]" /> Receives</span>
      </p>
      {service && (
        <div ref={result} aria-live="polite" className="mt-8 scroll-mt-24">
          <div key={service.slug} className="kh-swap grid gap-8 rounded-3xl bg-[color:var(--sheet)] p-6 sm:p-8 md:grid-cols-3">
            <div>
              <h2 className="text-2xl font-semibold">{service.name}</h2>
              <p className="mt-2 text-base text-[color:var(--ink-soft)]">{service.promise}</p>
              <Link href={`/services/${service.slug}`} className="mt-4 inline-flex min-h-11 items-center text-base font-semibold underline underline-offset-4">See {service.name.toLowerCase()}</Link>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[color:var(--lake)]">Receives</h3>
              <ul className="mt-2 space-y-2 text-base">{receivesFrom(pick).map((l) => <li key={l.from}>{l.what}<span className="block text-sm text-[color:var(--ink-soft)]">from {serviceBySlug(l.from)?.name}</span></li>)}{receivesFrom(pick).length === 0 && <li className="text-[color:var(--ink-soft)]">The story often starts here.</li>}</ul>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[color:var(--thread-ink)]">Hands on</h3>
              <ul className="mt-2 space-y-2 text-base">{handsTo(pick).map((l) => <li key={l.to}>{l.what}<span className="block text-sm text-[color:var(--ink-soft)]">to {serviceBySlug(l.to)?.name}</span></li>)}{handsTo(pick).length === 0 && <li className="text-[color:var(--ink-soft)]">The story arrives here.</li>}</ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
