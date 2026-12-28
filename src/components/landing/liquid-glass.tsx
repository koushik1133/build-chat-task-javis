"use client";

import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Glass that bends what is behind it near its rim.
 *
 * Same rim refraction idea as liquid-glass-js (MIT, Armagan Amcalar), done with an
 * SVG displacement filter: that library photographs the whole page with html2canvas
 * on load, which is slow and cannot see live WebGL. Only Chromium can use an SVG
 * filter as a backdrop; other browsers keep the frosted fallback from landing.css.
 */
function displacementMap(w: number, h: number, radius: number, rim: number): string | null {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const img = ctx.createImageData(w, h);
  const hx = w / 2;
  const hy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5 - hx;
      const py = y + 0.5 - hy;
      const qx = Math.abs(px) - hx + radius;
      const qy = Math.abs(py) - hy + radius;
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const len = Math.hypot(ox, oy);
      const inside = -(len + Math.min(Math.max(qx, qy), 0) - radius);
      const t = Math.max(0, 1 - inside / rim);
      const bend = t * t;
      let nx = 0;
      let ny = 0;
      if (len > 0) {
        nx = (Math.sign(px) * ox) / len;
        ny = (Math.sign(py) * oy) / len;
      } else if (qx > qy) nx = Math.sign(px);
      else ny = Math.sign(py);
      const o = (y * w + x) * 4;
      img.data[o] = 128 - nx * bend * 127;
      img.data[o + 1] = 128 - ny * bend * 127;
      img.data[o + 2] = 128;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL();
}

function supportsLens(): boolean {
  if (window.matchMedia("(prefers-reduced-transparency: reduce)").matches) return false;
  const brands = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands ?? [];
  return brands.some((b) => b.brand === "Chromium") && CSS.supports("backdrop-filter", "url(#a)");
}

export function LiquidGlass({ children, className, radius = 16, as: Tag = "div" }: { children: React.ReactNode; className?: string; radius?: number; as?: "div" | "header" | "li" }) {
  const id = `lens${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const ref = useRef<HTMLElement | null>(null);
  const [lens, setLens] = useState<{ map: string; w: number; h: number } | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !supportsLens()) return;
    let timer = 0;
    const measure = () => {
      const w = Math.round(el.offsetWidth);
      const h = Math.round(el.offsetHeight);
      if (w < 8 || h < 8 || w * h > 700_000) return;
      const map = displacementMap(w, h, Math.min(radius, h / 2), 18);
      if (map) setLens({ map, w, h });
    };
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, 120);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      window.clearTimeout(timer);
    };
  }, [radius]);

  return (
    <Tag
      ref={(node: HTMLElement | null) => {
        ref.current = node;
      }}
      className={cn("kh-glass", className)}
      style={{ borderRadius: radius, ...(lens ? { backdropFilter: `url(#${id}) blur(3px) saturate(1.5)` } : null) }}
    >
      {lens && (
        <svg aria-hidden="true" width="0" height="0" className="absolute">
          <filter id={id} x="0" y="0" width={lens.w} height={lens.h} filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
            <feImage href={lens.map} x="0" y="0" width={lens.w} height={lens.h} result="map" />
            <feDisplacementMap in="SourceGraphic" in2="map" scale="42" xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </svg>
      )}
      {children}
    </Tag>
  );
}
