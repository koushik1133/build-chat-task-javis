"use client";

import dynamic from "next/dynamic";
import { useRef } from "react";
import { useCanRender3D, useInView } from "./hooks";
import { LiquidGlass } from "./liquid-glass";
import { SafeVisual } from "./safe-visual";

const ThreadScene = dynamic(() => import("./thread-scene"), { ssr: false });
const GradientBackdrop = dynamic(() => import("./gradient-backdrop"), { ssr: false });

const CARDS = [
  { page: "Message", who: "Maya", text: "Our kitchen tap is leaking. Can anyone come this week?", note: "Answered at 9:13 am" },
  { page: "Visit", who: "Thursday, 10:00 am", text: "Daniel, tap repair. Address and notes attached.", note: "Booked by Maya" },
  { page: "Invoice", who: "$117.00", text: "Filled in from Daniel's job sheet.", note: "Paid at 11:52 am" },
];

function StillThread() {
  return (
    <svg viewBox="0 0 1200 520" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
      <path d="M-20 170 C 120 120, 240 190, 360 165 S 520 70, 620 80 S 800 190, 900 165 S 1120 90, 1240 130" fill="none" stroke="#ff7a2a" strokeWidth="10" strokeLinecap="round" />
    </svg>
  );
}

/** The hero picture: one thread of work, with the three moments an owner recognises. */
export function HeroStage() {
  const ref = useRef<HTMLDivElement>(null);
  const can = useCanRender3D();
  const inView = useInView(ref, "120px");
  return (
    <div ref={ref} className="relative overflow-hidden rounded-3xl" style={{ background: "#2b7a6e" }}>
      <div aria-hidden="true" className="absolute inset-0">
        {can && <SafeVisual fallback={null}><GradientBackdrop active={inView} /></SafeVisual>}
        {can ? (
          <SafeVisual fallback={<StillThread />}><div className="absolute inset-0"><ThreadScene active={inView} /></div></SafeVisual>
        ) : <StillThread />}
      </div>
      <ol className="relative grid min-h-[30rem] content-end gap-3 p-4 sm:p-8 md:min-h-[27rem] md:grid-cols-3 md:items-stretch md:gap-6" aria-label="Example: one customer from message to payment">
        {CARDS.map((c) => (
          <LiquidGlass as="li" key={c.page} className="p-4">
            <p className="text-xs font-semibold text-[color:var(--ink-soft)]">{c.page}</p>
            <p className="mt-2 text-lg font-semibold">{c.who}</p>
            <p className="mt-1 text-sm">{c.text}</p>
            <p className="mt-3 text-sm font-semibold text-[color:var(--lake)]">{c.note}</p>
          </LiquidGlass>
        ))}
      </ol>
    </div>
  );
}
