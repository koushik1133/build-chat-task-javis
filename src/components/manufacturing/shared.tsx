"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Drawer } from "@/components/ui/dialog";
import { Banner } from "@/components/ui/feedback";
import { api } from "@/components/finance/shared";
import type { Tone } from "@/components/ui/pill";
import type { ProductionStatus } from "@/lib/manufacturing/pure";

export type Notice = { tone: "success" | "error"; text: string };

export interface ProductLite {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  cost_minor: number;
  currency: string;
  track_stock: boolean;
  stock_available: number;
}

/** Products for pickers (one fetch per mount, capped). */
export function useProducts(): { products: ProductLite[]; byId: Map<string, ProductLite>; error: string | null } {
  const [products, setProducts] = useState<ProductLite[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<{ products: ProductLite[] }>("/api/products?limit=500")
      .then((r) => live && setProducts(r.products.filter((p) => (p as { kind?: string }).kind !== "service")))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Could not load products"));
    return () => {
      live = false;
    };
  }, []);
  return { products, byId: new Map(products.map((p) => [p.id, p])), error };
}

export const STATUS_TONE: Record<ProductionStatus, Tone> = { draft: "neutral", released: "info", in_progress: "accent", completed: "success", cancelled: "danger" };

export function ProgressBar({ value, label }: { value: number; label: string }) {
  const v = Math.min(Math.max(Math.round(value), 0), 100);
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={v} className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
      <div className="h-full rounded-full bg-primary motion-safe:transition-all" style={{ width: `${v}%` }} />
    </div>
  );
}

export function errText(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

/** The page banner is hidden behind an open drawer, so drawers show results themselves too. */
export function useDrawerNotice(notify: (n: Notice) => void) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const report = useCallback(
    (n: Notice) => {
      setNotice(n);
      notify(n);
    },
    [notify]
  );
  const banner = notice ? <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-0">{notice.text}</Banner> : null;
  return { banner, report };
}

/** Side drawer with a titled header (the kit drawer supplies the close button). */
export function SideDrawer({ title, onClose, children }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode }) {
  const id = useId();
  return (
    <Drawer labelledBy={id} onClose={onClose} header={<h2 id={id} className="min-w-0 truncate text-base font-semibold">{title}</h2>}>
      {children}
    </Drawer>
  );
}
