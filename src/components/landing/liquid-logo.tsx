"use client";

import dynamic from "next/dynamic";
import { useRef } from "react";
import { useCanRender3D, useInView } from "./hooks";
import { SafeVisual } from "./safe-visual";

const LiquidMetalMark = dynamic(() => import("./liquid-metal-mark"), { ssr: false });

function Mark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <circle cx="16" cy="16" r="9" stroke="var(--thread)" strokeWidth="2.5" />
      <circle cx="16" cy="16" r="3.5" fill="var(--thread)" />
      <circle cx="16" cy="7" r="2.5" fill="var(--thread)" />
      <circle cx="23.8" cy="20.5" r="2.5" fill="var(--thread)" />
      <circle cx="8.2" cy="20.5" r="2.5" fill="var(--thread)" />
    </svg>
  );
}

export function BrandMark({ size = 28 }: { size?: number }) {
  return <Mark size={size} />;
}

/**
 * The mark as liquid metal. Uses Paper Shaders (Apache 2.0), the engine behind
 * the liquid-logo demo, because the demo's own source has a noncompete licence.
 */
export function LiquidLogo({ size = 240 }: { size?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const can = useCanRender3D();
  const near = useInView(ref, "200px");
  return (
    <div ref={ref} aria-hidden="true" className="grid place-items-center" style={{ width: size, height: size }}>
      {can && near ? (
        <SafeVisual fallback={<Mark size={Math.round(size * 0.7)} />}><LiquidMetalMark size={size} /></SafeVisual>
      ) : (
        <Mark size={Math.round(size * 0.7)} />
      )}
    </div>
  );
}
