"use client";

import { useState } from "react";
import { TRADES } from "./content";

export function Trades() {
  const [id, setId] = useState(TRADES[0].id);
  const t = TRADES.find((x) => x.id === id) ?? TRADES[0];
  return (
    <div className="grid gap-8 md:grid-cols-[16rem_1fr]">
      <fieldset>
        <legend className="text-sm font-semibold text-[color:var(--ink-soft)]">I run a</legend>
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-1">
          {TRADES.map((x) => (
            <label key={x.id} className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-[color:var(--line)] px-4 text-base font-medium transition-colors duration-300 hover:bg-[color:var(--sheet)] has-[:checked]:border-[color:var(--ink)] has-[:checked]:bg-[color:var(--sheet)] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2">
              <input type="radio" name="trade" value={x.id} checked={x.id === id} onChange={() => setId(x.id)} className="h-4 w-4 accent-[color:var(--thread)]" />
              {x.name}
            </label>
          ))}
        </div>
      </fieldset>
      <div aria-live="polite">
        <div key={t.id} className="kh-swap rounded-3xl bg-[color:var(--sheet)] p-6 sm:p-8">
          <p className="text-2xl font-semibold">{t.worry}</p>
          <ol className="mt-6 space-y-6">
            {t.day.map((d) => (
              <li key={d.when} className="grid gap-1 sm:grid-cols-[6rem_1fr] sm:gap-4">
                <span className="text-sm font-semibold text-[color:var(--thread-ink)]">{d.when}</span>
                <span>
                  <span className="block text-base font-medium">{d.what}</span>
                  <span className="mt-1 block text-sm text-[color:var(--ink-soft)]">In {d.page}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
