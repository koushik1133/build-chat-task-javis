"use client";

import { useEffect, useRef, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import { PREVIEW_SANDBOX_STATIC } from "@/lib/studio/safety";
import { cn } from "@/lib/utils";

export type Device = "desktop" | "phone";

const WIDTHS: Record<Device, number> = { desktop: 1280, phone: 390 };

/** No entrance animations while editing: every change would replay them and the page would flash. */
export function still(html: string): string {
  return html.replace("</head>", "<style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head>");
}

/** The size of an element, followed as it changes. */
function useSize<E extends HTMLElement>() {
  const ref = useRef<E>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, size] as const;
}

/**
 * Two frames take turns, so an edit swaps in only once the new page has loaded and the preview never flashes white.
 * The frames are fully sandboxed: no script, no access to the signed-in session.
 */
function BufferedFrame({ html, title, style }: { html: string; title: string; style: React.CSSProperties }) {
  const [buffer, setBuffer] = useState<{ docs: [string, string]; front: 0 | 1 }>({ docs: [html, ""], front: 0 });
  // Web fonts can hold back the first paint for a few seconds; say so rather than showing an empty box.
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setBuffer((b) => {
      if (b.docs[b.front] === html) return b;
      const back = b.front === 0 ? 1 : 0;
      // Already loaded in the hidden frame: no load event is coming, so swap now.
      if (b.docs[back] === html) return { ...b, front: back };
      const docs: [string, string] = [...b.docs];
      docs[back] = html;
      return { ...b, docs };
    });
  }, [html]);

  return (
    <>
      {!loaded && (
        <p role="status" className="absolute inset-x-0 top-10 z-20 text-center text-sm text-neutral-500">
          Loading the preview
        </p>
      )}
      {([0, 1] as const).map((slot) => {
        const front = buffer.front === slot;
        return (
          <iframe
            key={slot}
            title={front ? title : `${title} (loading)`}
            aria-hidden={front ? undefined : true}
            tabIndex={front ? 0 : -1}
            sandbox={PREVIEW_SANDBOX_STATIC}
            srcDoc={buffer.docs[slot]}
            onLoad={() => {
              if (front) setLoaded(true);
              setBuffer((b) => (b.front !== slot && b.docs[slot] === html && html ? { ...b, front: slot } : b));
            }}
            className={cn("absolute start-0 top-0 border-0 bg-white", front ? "z-10" : "pointer-events-none opacity-0")}
            style={style}
          />
        );
      })}
    </>
  );
}

/** A page at its real width, scaled to fit whatever room there is. */
export function Preview({ html, device, title, className }: { html: string; device: Device; title: string; className?: string }) {
  const [ref, size] = useSize<HTMLDivElement>();
  const width = WIDTHS[device];
  const scale = size.width ? Math.min(1, size.width / width) : 1;
  const height = size.height ? size.height / scale : 0;
  return (
    <div ref={ref} className={cn("relative h-full min-h-0 w-full overflow-hidden", className)}>
      {size.width > 0 && (
        <div
          className={cn("absolute top-0 overflow-hidden bg-white shadow-sm", device === "phone" ? "rounded-2xl border border-border" : "rounded-lg border border-border")}
          style={{ width: width * scale, height: size.height, left: Math.max(0, (size.width - width * scale) / 2) }}
        >
          <BufferedFrame html={still(html)} title={title} style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top left" }} />
        </div>
      )}
    </div>
  );
}

/** A small still picture of a page, for choosing between styles. */
export function Thumbnail({ html, className }: { html: string; className?: string }) {
  const [ref, size] = useSize<HTMLDivElement>();
  const scale = size.width / WIDTHS.desktop;
  return (
    <div ref={ref} aria-hidden className={cn("pointer-events-none relative aspect-[4/3] w-full overflow-hidden bg-secondary", className)}>
      {scale > 0 && (
        <iframe
          title="Style sample"
          tabIndex={-1}
          loading="lazy"
          sandbox={PREVIEW_SANDBOX_STATIC}
          srcDoc={still(html)}
          className="absolute start-0 top-0 border-0 bg-white"
          style={{ width: WIDTHS.desktop, height: size.height / scale, transform: `scale(${scale})`, transformOrigin: "top left" }}
        />
      )}
    </div>
  );
}

export function DeviceToggle({ value, onChange }: { value: Device; onChange: (d: Device) => void }) {
  const options = [
    { id: "desktop" as const, label: "Desktop preview", Icon: Monitor },
    { id: "phone" as const, label: "Phone preview", Icon: Smartphone },
  ];
  return (
    <div role="group" aria-label="Preview size" className="hidden shrink-0 rounded-md border border-border bg-card p-0.5 sm:inline-flex">
      {options.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={value === id}
          onClick={() => onChange(id)}
          className={cn(
            "inline-flex h-9 w-10 items-center justify-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-7 sm:w-9",
            value === id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon className="h-4 w-4" aria-hidden />
        </button>
      ))}
    </div>
  );
}
