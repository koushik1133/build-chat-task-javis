"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** Rises into place once, the first time it enters the viewport. */
export function Reveal({ children, className }: { children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) {
        setSeen(true);
        io.disconnect();
      }
    }, { threshold: 0.08 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <div ref={ref} data-seen={seen} className={cn("kh-reveal", className)}>{children}</div>;
}

/** Tagline whose words light up in reading order as they cross the middle of the screen. */
export function WordReveal({ lines }: { lines: string[] }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const [lit, setLit] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const words = [...el.querySelectorAll<HTMLElement>("[data-word]")];
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting || e.boundingClientRect.top < 0) {
          const i = Number((e.target as HTMLElement).dataset.word);
          setLit((n) => Math.max(n, i + 1));
        }
      }
    }, { rootMargin: "0px 0px -38% 0px", threshold: 1 });
    words.forEach((w) => io.observe(w));
    return () => io.disconnect();
  }, []);
  let i = -1;
  return (
    <h2 ref={ref} className="max-w-[680px] text-3xl font-semibold sm:text-5xl">
      {lines.map((line) => (
        <span key={line} className="block">
          {line.split(" ").map((w) => {
            i += 1;
            return (
              <span key={`${line}-${i}`} data-word={i} data-on={i < lit} className="kh-word" style={{ transitionDelay: `${(i % 6) * 70}ms` }}>
                {w}{" "}
              </span>
            );
          })}
        </span>
      ))}
    </h2>
  );
}
