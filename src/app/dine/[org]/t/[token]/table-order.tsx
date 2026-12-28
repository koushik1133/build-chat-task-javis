"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Minus, Plus, Trash2 } from "lucide-react";
import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import type { MessageKey } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import type { publicMenu } from "@/lib/restaurant/menu";
import type { Allergen, Dietary } from "@/lib/restaurant/pure";
import { cn } from "@/lib/utils";

type Menu = ReturnType<typeof publicMenu>;
type Item = Menu["menus"][number]["sections"][number]["items"][number];
interface Payload extends Menu {
  table: string;
  open: boolean;
  orders: Array<{ client_uuid: string; status: "pending" | "accepted" | "rejected"; total_minor: number; currency: string }>;
}
interface CartLine {
  key: string;
  item: Item;
  option_ids: string[];
  qty: number;
}

const ERRORS: Partial<Record<string, MessageKey>> = {
  not_seated: "public.dine.table.notSeated",
  too_many_pending: "public.dine.table.tooMany",
  ordering_closed: "public.dine.table.closed",
  sold_out: "public.dine.table.changed",
  unavailable: "public.dine.table.changed",
  modifier_required: "public.dine.table.changed",
  modifier_min: "public.dine.table.changed",
  modifier_max: "public.dine.table.changed",
  modifier_unknown: "public.dine.table.changed",
};
const ORDER_STATUS: Record<"pending" | "accepted" | "rejected", MessageKey> = { pending: "public.dine.table.pending", accepted: "public.dine.table.accepted", rejected: "public.dine.table.declined" };
const ALLERGEN = (a: Allergen): MessageKey => `public.dine.allergen.${a}`;
const DIET = (d: Dietary): MessageKey => `public.dine.diet.${d}`;

const eachPrice = (l: Pick<CartLine, "item" | "option_ids">): number => Math.max(0, l.item.price_minor + l.item.groups.flatMap((g) => g.options).filter((o) => l.option_ids.includes(o.id)).reduce((s, o) => s + o.price_minor, 0));

/** Ordering from the table. The cart shows a guide price; the kitchen gets what the server prices. */
export function TableOrder({ org, token, table }: { org: string; token: string; table: string }) {
  const t = useT();
  const f = useFormat();
  const locale = useLocale();
  const url = `/api/dine/${encodeURIComponent(org)}/t/${encodeURIComponent(token)}`;
  const storeKey = `kh_dine_${token.slice(0, 12)}`;
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [picking, setPicking] = useState<Item | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const uuid = useRef<string | null>(null);
  const mine = useRef<string[]>([]);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${url}?orders=${mine.current.join(",")}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setData((await res.json()) as Payload);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [url]);
  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(window.sessionStorage.getItem(storeKey) ?? "[]");
      if (Array.isArray(saved)) mine.current = saved.filter((x): x is string => typeof x === "string").slice(-20);
    } catch {
      /* private mode: orders are remembered for this page view only */
    }
    void load();
    const timer = setInterval(() => void load(), 15_000);
    return () => clearInterval(timer);
  }, [load, storeKey]);

  const total = useMemo(() => cart.reduce((s, l) => s + l.qty * eachPrice(l), 0), [cart]);

  function addLine(item: Item, optionIds: string[], qty: number) {
    const key = `${item.id}:${[...optionIds].sort().join(",")}`;
    setCart((c) => (c.some((l) => l.key === key) ? c.map((l) => (l.key === key ? { ...l, qty: Math.min(20, l.qty + qty) } : l)) : [...c, { key, item, option_ids: optionIds, qty }]));
    setNotice(null);
  }

  async function send() {
    if (busy || cart.length === 0) return;
    setBusy(true);
    setNotice(null);
    uuid.current ??= crypto.randomUUID();
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_uuid: uuid.current, ...(name.trim() ? { guest_name: name.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}), lines: cart.map((l) => ({ item_id: l.item.id, qty: l.qty, option_ids: l.option_ids })) }) });
      const body = (await res.json().catch(() => null)) as { status?: "pending" | "accepted" | "rejected"; error?: string } | null;
      if (!res.ok || !body?.status) {
        if (res.status < 500) {
          uuid.current = null;
          void load();
        }
        throw new LocalizedError(publicErrorText(t, locale, res.status, body, ERRORS, "public.dine.failed"));
      }
      mine.current = [...mine.current, uuid.current].slice(-20);
      try {
        window.sessionStorage.setItem(storeKey, JSON.stringify(mine.current));
      } catch {
        /* ignore */
      }
      uuid.current = null;
      setCart([]);
      setNote("");
      setNotice({ tone: "success", text: t(body.status === "accepted" ? "public.dine.table.sentAccepted" : body.status === "rejected" ? "public.dine.table.rejected" : "public.dine.table.sentPending") });
      void load();
    } catch (err) {
      setNotice({ tone: "error", text: localizedMessage(err, t("public.dine.failed")) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-6 pb-40 sm:px-6">
      <h1 className="text-2xl font-semibold">{t("public.dine.table.title", { table })}</h1>
      {notice && <Banner tone={notice.tone} className="mt-4">{notice.text}</Banner>}
      {!data && failed ? (
        <ErrorState className="mt-6" message={t("public.dine.loadFailed")} onRetry={() => void load()} />
      ) : !data ? (
        <Loading label={t("public.dine.loading")} />
      ) : !data.open ? (
        <p className="mt-6 rounded-lg border border-border p-6 text-center text-sm">{t("public.dine.table.closed")}</p>
      ) : data.menus.length === 0 ? (
        <p className="mt-6 rounded-lg border border-border p-6 text-center text-sm">{t("public.dine.table.empty")}</p>
      ) : (
        data.menus.map((m) => (
          <section key={m.id} className="mt-6" aria-label={m.name}>
            {data.menus.length > 1 && <h2 className="text-lg font-semibold" dir="auto">{m.name}</h2>}
            {m.sections.map((s) => (
              <div key={s.id} className="mt-4">
                <h3 className="border-b border-border pb-1 font-medium" dir="auto">{s.name}</h3>
                <ul className="divide-y divide-border">
                  {s.items.map((i) => (
                    <li key={i.id} className="flex items-start justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <p className="font-medium" dir="auto">{i.name}</p>
                        {i.description && <p className="mt-0.5 text-sm text-muted-foreground" dir="auto">{i.description}</p>}
                        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm tabular-nums">
                          <span>{f.money(i.price_minor, data.currency)}</span>
                          {i.happy && <><Pill tone="success">{t("public.dine.table.happy")}</Pill><span className="text-xs text-muted-foreground">{t("public.dine.table.was", { amount: f.money(i.regular_minor, data.currency) })}</span></>}
                          {i.dietary.map((d) => <Pill key={d} tone="info">{t(DIET(d))}</Pill>)}
                        </p>
                        {i.allergens.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{t("public.dine.table.allergens", { list: new Intl.ListFormat(f.tag, { type: "unit" }).format(i.allergens.map((a) => t(ALLERGEN(a)))) })}</p>}
                      </div>
                      {i.sold_out ? (
                        <Pill tone="neutral" className="shrink-0">{t("public.dine.table.soldOut")}</Pill>
                      ) : (
                        <Button variant="outline" touch className="shrink-0" aria-label={t("public.dine.table.addItem", { name: i.name })} onClick={() => (i.groups.length > 0 ? setPicking(i) : addLine(i, [], 1))}>
                          <Plus className="h-4 w-4" aria-hidden /> {t("public.dine.table.add")}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        ))
      )}

      {data && data.orders.length > 0 && (
        <section className="mt-8" aria-labelledby="dine-earlier">
          <h2 id="dine-earlier" className="text-sm font-medium">{t("public.dine.table.earlier")}</h2>
          <ul className="mt-2 space-y-1 text-sm">
            {data.orders.map((o) => (
              <li key={o.client_uuid} className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
                <span className="tabular-nums">{f.money(o.total_minor, o.currency)}</span>
                <Pill tone={o.status === "accepted" ? "success" : o.status === "rejected" ? "danger" : "warning"}>{t(ORDER_STATUS[o.status])}</Pill>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data && cart.length > 0 && (
        <section aria-labelledby="dine-cart" className="mt-8 rounded-lg border border-border bg-card p-4">
          <h2 id="dine-cart" className="font-semibold">{t("public.dine.table.yourOrder")}</h2>
          <ul className="mt-3 space-y-3">
            {cart.map((l) => (
              <li key={l.key} className="flex items-start justify-between gap-2 text-sm">
                <div className="min-w-0">
                  <p dir="auto">{l.item.name}</p>
                  {l.option_ids.length > 0 && <p className="text-xs text-muted-foreground" dir="auto">{l.item.groups.flatMap((g) => g.options).filter((o) => l.option_ids.includes(o.id)).map((o) => o.name).join(", ")}</p>}
                  <p className="tabular-nums text-muted-foreground">{f.money(l.qty * eachPrice(l), data.currency)}</p>
                </div>
                <Stepper qty={l.qty} label={l.item.name} onChange={(q) => setCart((c) => (q === 0 ? c.filter((x) => x.key !== l.key) : c.map((x) => (x.key === l.key ? { ...x, qty: q } : x))))} />
              </li>
            ))}
          </ul>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Field label={t("public.dine.table.yourName")}><Input maxLength={60} autoComplete="given-name" value={name} onChange={(e) => setName(e.target.value)} className="h-11" /></Field>
            <Field label={t("public.dine.table.noteLabel")}><Textarea rows={1} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">{t("public.dine.table.totalNote")}</p>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-lg font-semibold tabular-nums" aria-live="polite">{t("public.dine.table.total", { amount: f.money(total, data.currency) })}</p>
            <Button touch disabled={busy} onClick={() => void send()}>
              {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t(busy ? "public.dine.table.sending" : "public.dine.table.send")}
            </Button>
          </div>
        </section>
      )}
      {picking && data && <Options item={picking} currency={data.currency} onClose={() => setPicking(null)} onAdd={(ids, qty) => { addLine(picking, ids, qty); setPicking(null); }} />}
    </div>
  );
}

function Stepper({ qty, label, onChange }: { qty: number; label: string; onChange: (q: number) => void }) {
  const t = useT();
  const f = useFormat();
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label={`${t("public.dine.table.quantity")}: ${label}`}>
      <Button variant="outline" className="h-11 w-11 p-0" aria-label={t("public.dine.table.remove")} onClick={() => onChange(qty - 1)}>{qty === 1 ? <Trash2 className="h-4 w-4" aria-hidden /> : <Minus className="h-4 w-4" aria-hidden />}</Button>
      <span className="w-8 text-center tabular-nums" aria-live="polite">{f.number(qty)}</span>
      <Button variant="outline" className="h-11 w-11 p-0" aria-label={t("public.dine.table.add")} disabled={qty >= 20} onClick={() => onChange(qty + 1)}><Plus className="h-4 w-4" aria-hidden /></Button>
    </div>
  );
}

function Options({ item, currency, onAdd, onClose }: { item: Item; currency: string; onAdd: (ids: string[], qty: number) => void; onClose: () => void }) {
  const t = useT();
  const f = useFormat();
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const [qty, setQty] = useState(1);
  const ids = Object.values(chosen).flat();
  const complete = item.groups.every((g) => {
    const n = (chosen[g.id] ?? []).length;
    return (!g.required || n >= g.min) && (n === 0 || n >= g.min) && (g.max === 0 || n <= g.max);
  });
  return (
    <Dialog title={t("public.dine.table.options", { name: item.name })} onClose={onClose}>
      <div className="space-y-5">
        {item.groups.map((g) => {
          const picked = chosen[g.id] ?? [];
          const single = g.max === 1;
          return (
            <fieldset key={g.id}>
              <legend className="mb-1 text-sm font-medium"><span dir="auto">{g.name}</span> <span className="text-xs font-normal text-muted-foreground">{g.required ? t("public.dine.table.required") : ""} {!single && g.max > 0 ? (g.min > 0 ? t("public.dine.table.chooseBetween", { min: g.min, max: g.max }) : t("public.dine.table.chooseUpTo", { max: g.max })) : ""}</span></legend>
              <div className="divide-y divide-border rounded-lg border border-border">
                {g.options.map((o) => {
                  const on = picked.includes(o.id);
                  const full = !single && g.max > 0 && picked.length >= g.max && !on;
                  return (
                    <label key={o.id} className={cn("flex min-h-11 items-center justify-between gap-3 px-3 text-sm", o.sold_out || full ? "opacity-50" : "cursor-pointer")}>
                      <span className="flex min-w-0 items-center gap-2">
                        <input type={single ? "radio" : "checkbox"} name={g.id} checked={on} disabled={o.sold_out || full} className="h-4 w-4 accent-primary" onChange={() => setChosen({ ...chosen, [g.id]: single ? [o.id] : on ? picked.filter((x) => x !== o.id) : [...picked, o.id] })} />
                        <span dir="auto">{o.name}</span>
                      </span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">{o.sold_out ? t("public.dine.table.soldOut") : o.price_minor !== 0 ? `${o.price_minor > 0 ? "+" : ""}${f.money(o.price_minor, currency)}` : ""}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm">{t("public.dine.table.quantity")}</span>
          <Stepper qty={qty} label={item.name} onChange={(q) => setQty(Math.max(1, q))} />
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>{t("public.dine.table.close")}</Button>
        <Button touch disabled={!complete} onClick={() => onAdd(ids, qty)}>{t("public.dine.table.add")} · {f.money(qty * eachPrice({ item, option_ids: ids }), currency)}</Button>
      </DialogFooter>
    </Dialog>
  );
}
