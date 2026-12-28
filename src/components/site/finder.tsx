"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { GROUPS, SERVICES } from "./services";
import { ServiceLink } from "./ui";

/** Search in the owner's own words, or pick the worry that sounds familiar. */
export function ServiceFinder() {
  const [q, setQ] = useState("");
  const id = useId();
  const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
  const hits = words.length === 0 ? SERVICES : SERVICES.filter((x) => {
    const hay = [x.name, x.worry, x.promise, ...x.customer, ...x.you, ...x.does].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  return (
    <div className="kh-wrap">
      <label htmlFor={id} className="text-sm font-semibold">What would you like to fix?</label>
      <input id={id} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Try: late payments, no shows, stock" className="mt-2 block min-h-12 w-full max-w-xl rounded-xl border border-[color:var(--line)] bg-[color:var(--sheet)] px-4 text-base" />
      <p role="status" className="mt-2 text-sm text-[color:var(--ink-soft)]">{words.length === 0 ? `${SERVICES.length} services, in the order your customer meets them` : `${hits.length} ${hits.length === 1 ? "service" : "services"} found`}</p>
      {hits.length === 0 && <p className="mt-8 text-lg">Nothing matches that yet. <Link href="/contact" className="font-semibold underline underline-offset-4">Tell us what you need</Link>.</p>}
      {GROUPS.map((g) => {
        const list = hits.filter((x) => x.group === g.id);
        return list.length === 0 ? null : (
          <section key={g.id} aria-labelledby={`g-${g.id}`} className="mt-12">
            <h2 id={`g-${g.id}`} className="text-3xl font-semibold">{g.name}</h2>
            <p className="mt-1 text-base text-[color:var(--ink-soft)]">{g.line}</p>
            <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{list.map((x) => <li key={x.slug}><ServiceLink service={x} /></li>)}</ul>
          </section>
        );
      })}
    </div>
  );
}
