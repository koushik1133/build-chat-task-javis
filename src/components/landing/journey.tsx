"use client";

import { useId, useRef, useState } from "react";
import { STAGES, type Stage } from "./content";

function CustomerSide({ s }: { s: Stage }) {
  return (
    <div className="rounded-2xl bg-[color:var(--lake-wash)] p-4 sm:p-6">
      <p className="text-sm font-semibold text-[color:var(--lake)]">Your customer sees</p>
      <div className="mt-4 rounded-xl bg-[color:var(--sheet)] p-4">
        <p className="text-base font-semibold">{s.customer.heading}</p>
        <ul className="mt-3 space-y-2 text-sm">
          {s.customer.lines.map((l, i) => (
            <li key={l} className={s.id === "hello" ? `w-fit max-w-[85%] rounded-xl px-3 py-2 ${i % 2 ? "bg-[color:var(--lake-wash)]" : "ms-auto bg-[color:var(--paper)]"}` : "whitespace-pre-wrap"}>{l}</li>
          ))}
        </ul>
        {s.customer.action && <p className="mt-4 rounded-lg bg-[color:var(--ink)] px-3 py-2 text-center text-sm font-semibold text-[color:var(--sheet)]">{s.customer.action}</p>}
      </div>
    </div>
  );
}

function YourSide({ s }: { s: Stage }) {
  return (
    <div className="rounded-2xl bg-[color:var(--sheet)] p-4 sm:p-6">
      <p className="text-sm font-semibold text-[color:var(--thread-ink)]">You see, in {s.page}</p>
      <div className="mt-4 rounded-xl bg-[color:var(--paper)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-base font-semibold">{s.you.heading}</p>
          <span className="rounded-full bg-[color:var(--lake-wash)] px-3 py-1 text-xs font-semibold text-[color:var(--lake)]">{s.you.status}</span>
        </div>
        <ul className="mt-3 space-y-2 text-sm">
          {s.you.lines.map((l) => <li key={l} className="whitespace-pre-wrap">{l}</li>)}
        </ul>
      </div>
    </div>
  );
}

/** The whole product as one story. Tabs walk the customer's path; every step says what it hands to the next. */
export function Journey() {
  const [at, setAt] = useState(0);
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const s = STAGES[at];

  const go = (i: number, focus = false) => {
    const n = (i + STAGES.length) % STAGES.length;
    setAt(n);
    if (focus) {
      tabs.current[n]?.focus();
      tabs.current[n]?.scrollIntoView({ block: "nearest", inline: "center" });
    }
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight") go(at + 1, true);
    else if (e.key === "ArrowLeft") go(at - 1, true);
    else if (e.key === "Home") go(0, true);
    else if (e.key === "End") go(STAGES.length - 1, true);
    else return;
    e.preventDefault();
  };

  return (
    <div>
      <div className="relative">
        <div aria-hidden="true" className="absolute inset-x-0 top-[26px] hidden h-1 rounded-full bg-[color:var(--line)] md:block">
          <div className="h-full origin-left rounded-full bg-[color:var(--thread)] transition-transform duration-500 [transition-timing-function:var(--curve)] motion-reduce:transition-none" style={{ transform: `scaleX(${(at + 0.5) / STAGES.length})` }} />
        </div>
        <div role="tablist" aria-label="A customer's path through KernelHub" onKeyDown={onKey} className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-2 md:mx-0 md:grid md:grid-cols-6 md:overflow-visible md:px-0">
          {STAGES.map((st, i) => {
            const on = i === at;
            return (
              <button key={st.id} ref={(n) => { tabs.current[i] = n; }} type="button" role="tab" id={`${id}-t${i}`} aria-selected={on} aria-controls={`${id}-p`} tabIndex={on ? 0 : -1} onClick={() => go(i)} className="relative flex min-w-[8.5rem] shrink-0 flex-col items-center gap-3 rounded-xl px-2 py-4 text-center md:min-w-0">
                <span aria-hidden="true" className={`h-6 w-6 rounded-full border-4 transition-colors duration-300 motion-reduce:transition-none ${i <= at ? "border-[color:var(--thread)]" : "border-[color:var(--line)]"} ${on ? "bg-[color:var(--thread)]" : "bg-[color:var(--paper)]"}`} />
                <span>
                  <span className={`block text-sm font-semibold ${on ? "" : "text-[color:var(--ink-soft)]"}`}>{st.step}</span>
                  <span className="mt-1 block text-xs text-[color:var(--ink-soft)]">{st.page}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <div role="tabpanel" id={`${id}-p`} aria-labelledby={`${id}-t${at}`} tabIndex={0} className="mt-6 rounded-3xl">
        <div key={s.id} className="kh-swap">
          <h3 className="text-2xl font-semibold sm:text-3xl">{s.title}</h3>
          <div className="mt-6 grid gap-4 md:grid-cols-2">
            <CustomerSide s={s} />
            <YourSide s={s} />
          </div>
          <p className="mt-4 flex items-start gap-3 text-base font-medium">
            <span aria-hidden="true" className="mt-2 h-2 w-8 shrink-0 rounded-full bg-[color:var(--thread)]" />
            {s.carries}
          </p>
        </div>
        <div className="mt-6 flex gap-3">
          <button type="button" onClick={() => go(at - 1)} disabled={at === 0} className="min-h-11 rounded-xl border border-[color:var(--line)] px-4 text-sm font-semibold transition-colors duration-300 hover:bg-[color:var(--sheet)] disabled:opacity-40">Previous step</button>
          <button type="button" onClick={() => go(at + 1)} disabled={at === STAGES.length - 1} className="min-h-11 rounded-xl border border-[color:var(--line)] px-4 text-sm font-semibold transition-colors duration-300 hover:bg-[color:var(--sheet)] disabled:opacity-40">Next step</button>
        </div>
      </div>
    </div>
  );
}
