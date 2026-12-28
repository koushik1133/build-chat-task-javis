"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useModal } from "@/components/ui/hooks";
import Link from "next/link";
import { Archive, BarChart3, Camera, Minus, PauseCircle, Plus, ScanLine, Search, ShoppingCart, Trash2, UserRound, Users, Wallet, WifiOff } from "lucide-react";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { CloseButton, Dialog, DialogFooter, Drawer } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/input";
import { formatMoney } from "@/lib/money/items.shared";
import { priceCart, type DiscountSpec, type RoundingRule, type TenderInput } from "@/lib/pos/cart";
import { enqueueSale, newClientUuid, offlineAllowed, pendingCount, syncQueued } from "@/lib/pos/offline";
import type { PosProduct } from "@/lib/pos/catalog";
import type { PosCustomer } from "@/lib/pos/customers";
import type { RegisterDTO } from "@/lib/pos/registers";
import type { SessionReport } from "@/lib/pos/reports";
import type { SaleDTO } from "@/lib/pos/sales";
import type { TillGiftCard } from "@/lib/pos/giftcards";
import type { SessionDTO } from "@/lib/pos/sessions";
import { minorPlaceholder, minorToText } from "@/lib/money/minor";
import { isNetworkError, METHOD_LABEL, parseAmount, posFetch, PosApiError, safeStorage } from "./api";
import { SessionDrawer } from "./session-drawer";
import { TenderDialog, type TenderQuote } from "./tender-dialog";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

interface CartItem {
  key: string;
  product_id: string | null;
  name: string;
  unit_minor: number;
  tax_rate_bp: number;
  qty: number;
  discount: DiscountSpec | null;
  override_minor: number | null;
  note: string | null;
  available: number | null;
}

interface Cashier {
  id: string;
  name: string;
  manager: boolean;
  token: string;
}

interface StaffOption {
  id: string;
  name: string;
  manager: boolean;
  has_pin: boolean;
}

interface ParkedSale {
  id: string;
  label: string | null;
  total_minor: number;
  lines: number;
  created_at: string;
  cart: { lines: Array<{ product_id?: string; name?: string; unit_minor?: number; tax_rate_bp?: number; qty: number; discount?: DiscountSpec | null; override_minor?: number | null; note?: string | null }>; contact_id?: string | null; cart_discount?: DiscountSpec | null; tip_minor?: number } | null;
}

interface Done {
  sale: SaleDTO | null;
  /** Gift cards this sale issued, with their codes (shown once). */
  gift_cards?: TillGiftCard[];
  offline: boolean;
  change_minor: number;
  total_minor: number;
}

const REG_KEY = "kh_pos_register";
const CASHIER_KEY = "kh_pos_cashier";

const PRINT_CSS = `
@media print {
  @page { size: 80mm auto; margin: 0; }
  body * { visibility: hidden !important; }
  #pos-receipt, #pos-receipt * { visibility: visible !important; }
  #pos-receipt { position: absolute; left: 0; top: 0; width: 80mm; padding: 4mm; font: 11px/1.35 ui-monospace, monospace; color: #000; background: #fff; }
}
@media screen { #pos-receipt { display: none; } }
`;

function lineInput(i: CartItem) {
  return i.product_id
    ? { product_id: i.product_id, qty: i.qty, ...(i.override_minor !== null ? { override_minor: i.override_minor } : {}), ...(i.discount ? { discount: i.discount } : {}), ...(i.note ? { note: i.note } : {}) }
    : { name: i.name, unit_minor: i.unit_minor, tax_rate_bp: i.tax_rate_bp, qty: i.qty, ...(i.discount ? { discount: i.discount } : {}), ...(i.note ? { note: i.note } : {}) };
}

export function PosTerminal() {
  const workspaceCurrency = useWorkspaceCurrency();
  const [registers, setRegisters] = useState<RegisterDTO[] | null>(null);
  const [register, setRegister] = useState<RegisterDTO | null>(null);
  const [session, setSession] = useState<SessionDTO | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "warn" | "info"; text: string } | null>(null);
  const [online, setOnline] = useState(true);
  const [canCamera, setCanCamera] = useState(false);
  const [pending, setPending] = useState(0);

  const [products, setProducts] = useState<PosProduct[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [category, setCategory] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [scan, setScan] = useState("");
  const scanRef = useRef<HTMLInputElement>(null);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [cartDiscount, setCartDiscount] = useState<DiscountSpec | null>(null);
  const [tip, setTip] = useState(0);
  const [customer, setCustomer] = useState<PosCustomer | null>(null);
  const [voucherCodes, setVoucherCodes] = useState<string[]>([]);
  const [points, setPoints] = useState(0);
  const [parkedId, setParkedId] = useState<string | null>(null);
  const [cashier, setCashier] = useState<Cashier | null>(null);

  const [sheet, setSheet] = useState(false);
  const [dialog, setDialog] = useState<null | "tender" | "customer" | "parked" | "session" | "staff" | "approval" | "discount" | "camera" | "zreport">(null);
  const [editKey, setEditKey] = useState<string | null>(null);
  const [quote, setQuote] = useState<TenderQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tenderError, setTenderError] = useState<string | null>(null);
  const [pendingTenders, setPendingTenders] = useState<TenderInput[] | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [zReport, setZReport] = useState<SessionReport | null>(null);
  const clientUuid = useRef<string>(newClientUuid());

  const currency = register?.currency ?? workspaceCurrency;
  const m = useCallback((v: number) => formatMoney(v, currency), [currency]);
  const rounding: RoundingRule = register?.settings.rounding ?? { increment: 1, mode: "nearest" };

  /* ── boot ─────────────────────────────────────────────────────────────── */
  const loadRegisters = useCallback(async () => {
    try {
      const r = await posFetch<{ registers: RegisterDTO[] }>("/api/pos/registers");
      setRegisters(r.registers);
      const saved = safeStorage("local")?.getItem(REG_KEY);
      const pick = r.registers.find((x) => x.id === saved) ?? (r.registers.length === 1 ? r.registers[0] : null);
      setRegister(pick ?? null);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load registers");
    }
  }, []);
  useEffect(() => {
    void loadRegisters();
    try {
      const raw = safeStorage("session")?.getItem(CASHIER_KEY);
      if (raw) setCashier(JSON.parse(raw) as Cashier);
    } catch {
      /* ignore */
    }
  }, [loadRegisters]);

  useEffect(() => {
    if (!register) return;
    safeStorage("local")?.setItem(REG_KEY, register.id);
    let live = true;
    void posFetch<{ session: SessionDTO | null }>(`/api/pos/sessions/current?register_id=${encodeURIComponent(register.id)}`)
      .then((r) => live && setSession(r.session))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [register]);

  const loadProducts = useCallback(async () => {
    if (!register) return;
    const sp = new URLSearchParams({ register_id: register.id });
    if (q.trim()) sp.set("q", q.trim());
    if (category) sp.set("category", category);
    try {
      const r = await posFetch<{ products: PosProduct[]; categories: string[] }>(`/api/pos/products?${sp}`);
      setProducts(r.products);
      setCategories(r.categories);
    } catch {
      /* offline: keep the last grid */
    }
  }, [register, q, category]);
  useEffect(() => {
    const t = setTimeout(() => void loadProducts(), 200);
    return () => clearTimeout(t);
  }, [loadProducts]);

  /* ── offline ──────────────────────────────────────────────────────────── */
  const refreshPending = useCallback(async () => setPending(await pendingCount()), []);
  const sync = useCallback(async () => {
    const r = await syncQueued();
    setPending(r.remaining);
    if (r.synced > 0) setNotice({ tone: "success", text: `${r.synced} offline sale${r.synced === 1 ? "" : "s"} synced` });
    if (r.errors.length > 0) setNotice({ tone: "error", text: `${r.errors.length} offline sale${r.errors.length === 1 ? "" : "s"} could not sync: ${r.errors[0].error}` });
  }, []);
  useEffect(() => {
    const update = () => setOnline(typeof navigator === "undefined" ? true : navigator.onLine);
    update();
    setCanCamera("BarcodeDetector" in window);
    void refreshPending();
    const goOnline = () => {
      update();
      void sync();
    };
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", update);
    if (navigator.onLine) void sync();
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", update);
    };
  }, [refreshPending, sync]);

  /* ── cart ─────────────────────────────────────────────────────────────── */
  const totals = useMemo(
    () => priceCart({ lines: cart.map((c) => ({ product_id: c.product_id, name: c.name, qty: c.qty, unit_minor: c.unit_minor, override_minor: c.override_minor, discount: c.discount, tax_rate_bp: c.tax_rate_bp })), cart_discount: cartDiscount, tip_minor: tip }, { inclusive: register?.default_tax_inclusive === true }),
    [cart, cartDiscount, tip, register]
  );
  const count = cart.reduce((s, c) => s + c.qty, 0);
  const refocus = () => setTimeout(() => scanRef.current?.focus(), 0);

  // Gift cards seen so far: the visible product list changes with search, and a scanned item may never be in it.
  const giftIds = useRef(new Set<string>());
  useEffect(() => {
    for (const p of products) if (p.is_gift_card) giftIds.current.add(p.id);
  }, [products]);

  const addProduct = (p: PosProduct) => {
    if (p.is_gift_card) giftIds.current.add(p.id);
    setCart((c) => {
      const hit = c.find((x) => x.product_id === p.id && x.override_minor === null && !x.discount);
      if (hit) return c.map((x) => (x === hit ? { ...x, qty: x.qty + 1 } : x));
      return [...c, { key: newClientUuid(), product_id: p.id, name: p.name, unit_minor: p.unit_price_minor, tax_rate_bp: p.tax_rate_bp, qty: 1, discount: null, override_minor: null, note: null, available: p.available }];
    });
    refocus();
  };
  // A product with options (sizes, colours) shows as one tile; tapping it lists the choices.
  const tiles = useMemo(() => {
    const out: Array<{ key: string; product: PosProduct; choices: PosProduct[] | null }> = [];
    const groups = new Map<string, PosProduct[]>();
    for (const p of products) {
      if (!p.parent_id) out.push({ key: p.id, product: p, choices: null });
      else if (groups.has(p.parent_id)) groups.get(p.parent_id)!.push(p);
      else {
        const list = [p];
        groups.set(p.parent_id, list);
        out.push({ key: p.parent_id, product: p, choices: list });
      }
    }
    return out;
  }, [products]);
  const [chooser, setChooser] = useState<{ name: string; choices: PosProduct[] } | null>(null);
  const openChoices = async (first: PosProduct, local: PosProduct[]) => {
    const name = first.parent_name ?? first.name;
    setChooser({ name, choices: local });
    if (!register || !first.parent_id) return;
    try {
      // A search may have matched only some of them; the picker always lists every choice.
      const r = await posFetch<{ products: PosProduct[] }>(`/api/pos/products?parent=${encodeURIComponent(first.parent_id)}&register_id=${encodeURIComponent(register.id)}&categories=0`);
      setChooser((cur) => (cur && cur.name === name ? { name, choices: r.products } : cur));
    } catch {
      /* offline: the choices already on screen */
    }
  };
  const setQty = (key: string, qty: number) => setCart((c) => (qty <= 0 ? c.filter((x) => x.key !== key) : c.map((x) => (x.key === key ? { ...x, qty } : x))));

  const lookupBarcode = async (code: string) => {
    const c = code.trim();
    if (!c || !register) return;
    const local = products.find((p) => p.barcode === c || p.sku === c);
    if (local) return addProduct(local);
    try {
      const r = await posFetch<{ product: PosProduct }>(`/api/pos/products?barcode=${encodeURIComponent(c)}&register_id=${encodeURIComponent(register.id)}`);
      addProduct(r.product);
    } catch (err) {
      if (err instanceof PosApiError && err.status === 404) {
        setQ(c);
        setNotice({ tone: "warn", text: `No product with barcode ${c}` });
      } else setNotice({ tone: "error", text: "Lookup failed. Check the connection." });
    } finally {
      refocus();
    }
  };

  const reset = () => {
    setCart([]);
    setCartDiscount(null);
    setTip(0);
    setCustomer(null);
    setVoucherCodes([]);
    setPoints(0);
    setParkedId(null);
    setQuote(null);
    setTenderError(null);
    setPendingTenders(null);
    clientUuid.current = newClientUuid();
    refocus();
  };

  const cartBody = useCallback(
    () => ({
      register_id: register?.id ?? "",
      lines: cart.map(lineInput),
      ...(cartDiscount ? { cart_discount: cartDiscount } : {}),
      ...(tip > 0 ? { tip_minor: tip } : {}),
      ...(customer ? { contact_id: customer.id } : {}),
    }),
    [register, cart, cartDiscount, tip, customer]
  );

  /* ── tender ───────────────────────────────────────────────────────────── */
  const requote = useCallback(
    async (codes: string[], pts: number) => {
      setVoucherCodes(codes);
      setPoints(pts);
      if (!online) {
        setQuote({ total_minor: totals.total_minor, subtotal_minor: totals.subtotal_minor, discount_minor: totals.discount_minor, tax_minor: totals.tax_minor, tip_minor: totals.tip_minor });
        return;
      }
      setQuoting(true);
      try {
        const r = await posFetch<{ totals: TenderQuote }>("/api/pos/sales/quote", { json: { ...cartBody(), ...(codes.length ? { voucher_codes: codes } : {}), ...(pts > 0 ? { loyalty_points: pts } : {}) } });
        setQuote(r.totals);
        setTenderError(null);
      } catch (err) {
        if (isNetworkError(err)) setQuote({ total_minor: totals.total_minor, subtotal_minor: totals.subtotal_minor, discount_minor: totals.discount_minor, tax_minor: totals.tax_minor, tip_minor: totals.tip_minor });
        else setTenderError(err instanceof Error ? err.message : "Could not price the sale");
      } finally {
        setQuoting(false);
      }
    },
    [online, totals, cartBody]
  );

  const openTender = () => {
    if (!session) return setNotice({ tone: "warn", text: "Open the till first" });
    setTenderError(null);
    setDialog("tender");
    void requote(voucherCodes, points);
  };

  const charge = async (tenders: TenderInput[], approval?: { staff_id: string; pin: string }) => {
    if (!register) return;
    setBusy(true);
    setTenderError(null);
    const payload: Record<string, unknown> = {
      ...cartBody(),
      client_uuid: clientUuid.current,
      tenders,
      ...(voucherCodes.length ? { voucher_codes: voucherCodes } : {}),
      ...(points > 0 ? { loyalty_points: points } : {}),
      ...(parkedId ? { parked_sale_id: parkedId } : {}),
      ...(cashier ? { staff_token: cashier.token } : {}),
      ...(approval ? { approval } : {}),
    };
    try {
      const r = await posFetch<{ sale: SaleDTO; gift_cards?: TillGiftCard[] }>("/api/pos/sales", { json: payload });
      setDone({ sale: r.sale, gift_cards: r.gift_cards, offline: false, change_minor: r.sale.change_minor, total_minor: r.sale.total_minor });
      setDialog(null);
      setSheet(false);
      reset();
    } catch (err) {
      // A gift card's code exists only on the sale response, so a cart with one cannot be queued offline.
      const hasGiftCard = cart.some((c) => c.product_id && giftIds.current.has(c.product_id));
      if (isNetworkError(err) && !hasGiftCard && offlineAllowed(tenders) && voucherCodes.length === 0 && points === 0) {
        await enqueueSale(clientUuid.current, payload);
        await refreshPending();
        const cashIn = tenders.filter((t) => t.method === "cash").reduce((s, t) => s + t.amount_minor, 0);
        const other = tenders.filter((t) => t.method !== "cash").reduce((s, t) => s + t.amount_minor, 0);
        const total = quote?.total_minor ?? totals.total_minor;
        setDone({ sale: null, offline: true, total_minor: total, change_minor: Math.max(0, cashIn + other - total) });
        setDialog(null);
        setSheet(false);
        reset();
      } else if (err instanceof PosApiError && err.code === "approval_required") {
        setPendingTenders(tenders);
        setDialog("approval");
      } else if (isNetworkError(err)) {
        setTenderError(hasGiftCard ? "No connection. A gift card can only be sold while you are online, so its code can be shown." : "No connection. Offline sales can only be paid in cash or on the card terminal, without vouchers or points.");
      } else setTenderError(err instanceof Error ? err.message : "Sale failed");
    } finally {
      setBusy(false);
    }
  };

  /* ── park ─────────────────────────────────────────────────────────────── */
  const park = async () => {
    if (!register || cart.length === 0) return;
    try {
      await posFetch("/api/pos/sales/park", { json: { ...cartBody(), ...(cashier ? { staff_token: cashier.token } : {}) } });
      if (parkedId) await posFetch(`/api/pos/sales/${parkedId}`, { method: "DELETE" }).catch(() => undefined);
      setNotice({ tone: "info", text: "Sale parked" });
      reset();
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Could not park the sale" });
    }
  };

  const resume = (p: ParkedSale) => {
    if (!p.cart) return;
    const byId = new Map(products.map((x) => [x.id, x]));
    setCart(
      p.cart.lines.map((l) => {
        const prod = l.product_id ? byId.get(l.product_id) : undefined;
        return { key: newClientUuid(), product_id: l.product_id ?? null, name: prod?.name ?? l.name ?? "Item", unit_minor: prod?.unit_price_minor ?? l.unit_minor ?? 0, tax_rate_bp: prod?.tax_rate_bp ?? l.tax_rate_bp ?? 0, qty: l.qty, discount: l.discount ?? null, override_minor: l.override_minor ?? null, note: l.note ?? null, available: prod?.available ?? null };
      })
    );
    setCartDiscount(p.cart.cart_discount ?? null);
    setTip(p.cart.tip_minor ?? 0);
    setParkedId(p.id);
    setDialog(null);
  };

  /* ── render ───────────────────────────────────────────────────────────── */
  if (loadError) return <ErrorState message={loadError} onRetry={() => void loadRegisters()} />;
  if (!registers) return <Loading label="Loading point of sale…" />;
  if (!register) return <RegisterPicker registers={registers} onPick={setRegister} onCreated={(r) => { setRegisters((x) => [...(x ?? []), r]); setRegister(r); }} />;
  if (!session)
    return (
      <>
        <OpenSession register={register} registers={registers} onSwitch={setRegister} onOpened={(s) => { setZReport(null); setDialog(null); setSession(s); }} />
        {dialog === "zreport" && zReport && <ZReportDialog report={zReport} onClose={() => setDialog(null)} />}
      </>
    );

  const editing = cart.find((c) => c.key === editKey) ?? null;
  const cartPanel = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border p-3">
        <button type="button" className="flex min-h-12 items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-secondary/60" data-creates={customer ? undefined : true} onClick={() => setDialog("customer")}>
          <UserRound className="h-5 w-5" aria-hidden="true" />
          {customer ? (
            <span>
              <span className="block font-medium">{customer.name}</span>
              <span className="block text-xs text-muted-foreground">{customer.points} pts · {m(customer.store_credit_minor)} credit</span>
            </span>
          ) : (
            <span>Add customer</span>
          )}
        </button>
        {customer && <Button type="button" variant="ghost" size="sm" className="min-h-12" onClick={() => setCustomer(null)}>Remove</Button>}
      </div>
      <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto" aria-label="Cart">
        {cart.length === 0 && <li className="p-6 text-center text-sm text-muted-foreground">Scan or tap a product to start a sale</li>}
        {totals.lines.map((l, i) => {
          const item = cart[i];
          return (
            <li key={item.key} className="space-y-1 p-3">
              <div className="flex items-start justify-between gap-2">
                <button type="button" className="min-h-10 flex-1 text-left text-sm font-medium" onClick={() => { setEditKey(item.key); setDialog("discount"); }}>
                  {l.name}
                  {(item.discount || l.overridden) && <span className="ml-2 text-xs text-primary">edited</span>}
                  {item.note && <span className="block text-xs text-muted-foreground">{item.note}</span>}
                  {item.available !== null && item.available < item.qty && <span className="block text-xs text-destructive">Only {Math.max(0, item.available)} in stock here</span>}
                </button>
                <span className="text-sm tabular-nums">{m(l.gross_minor - l.line_discount_minor)}</span>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" className="flex h-12 w-12 items-center justify-center rounded-lg border border-border" aria-label={`One less ${l.name}`} onClick={() => setQty(item.key, item.qty - 1)}><Minus className="h-4 w-4" aria-hidden="true" /></button>
                <span className="w-8 text-center tabular-nums" aria-label={`Quantity ${item.qty}`}>{item.qty}</span>
                <button type="button" className="flex h-12 w-12 items-center justify-center rounded-lg border border-border" aria-label={`One more ${l.name}`} onClick={() => setQty(item.key, item.qty + 1)}><Plus className="h-4 w-4" aria-hidden="true" /></button>
                <span className="flex-1 text-xs text-muted-foreground">{m(l.unit_minor)} each</span>
                <button type="button" className="flex h-12 w-12 items-center justify-center rounded-lg text-destructive" aria-label={`Remove ${l.name}`} onClick={() => setQty(item.key, 0)}><Trash2 className="h-4 w-4" aria-hidden="true" /></button>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="space-y-2 border-t border-border p-3 text-sm">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" className="min-h-12" onClick={() => { setEditKey(null); setDialog("discount"); }} disabled={cart.length === 0}>{cartDiscount ? "Edit cart discount" : "Cart discount"}</Button>
          {(register.settings.tip_presets ?? []).map((pct) => {
            const amt = Math.round(((totals.total_minor - totals.tip_minor) * pct) / 100);
            const on = tip === amt && amt > 0;
            return (
              <Button key={pct} type="button" variant={on ? "default" : "outline"} size="sm" className="min-h-12" aria-pressed={on} disabled={cart.length === 0} onClick={() => setTip(on ? 0 : amt)}>Tip {pct}%</Button>
            );
          })}
        </div>
        <dl className="grid grid-cols-2 gap-y-0.5">
          <dt className="text-muted-foreground">Subtotal</dt><dd className="text-right tabular-nums">{m(totals.subtotal_minor)}</dd>
          {totals.discount_minor > 0 && (<><dt className="text-muted-foreground">Discounts</dt><dd className="text-right tabular-nums">-{m(totals.discount_minor)}</dd></>)}
          <dt className="text-muted-foreground">Tax{totals.inclusive ? " (included)" : ""}</dt><dd className="text-right tabular-nums">{m(totals.tax_minor)}</dd>
          {totals.tip_minor > 0 && (<><dt className="text-muted-foreground">Tip</dt><dd className="text-right tabular-nums">{m(totals.tip_minor)}</dd></>)}
          <dt className="text-base font-semibold">Total</dt><dd className="text-right text-base font-semibold tabular-nums">{m(totals.total_minor)}</dd>
        </dl>
        <div className="grid grid-cols-[auto_1fr] gap-2">
          <Button type="button" variant="outline" className="h-14" disabled={cart.length === 0 || !online} onClick={() => void park()} aria-label="Park sale" title="Park this sale and serve the next customer"><PauseCircle className="h-5 w-5" aria-hidden="true" /></Button>
          <Button type="button" className="h-14 text-base" disabled={cart.length === 0} onClick={openTender}>Charge {m(totals.total_minor)}</Button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-[calc(100dvh-4rem)] flex-col">
      <style>{PRINT_CSS}</style>
      {(!online || pending > 0) && (
        <div role="status" className={`flex items-center gap-2 px-4 py-2 text-sm ${online ? "bg-amber-500/15" : "bg-destructive/15"}`}>
          <WifiOff className="h-4 w-4" aria-hidden="true" />
          {online ? `${pending} offline sale${pending === 1 ? "" : "s"} waiting to sync` : `Offline${pending ? ` · ${pending} sale${pending === 1 ? "" : "s"} queued` : ""}. Cash and card-terminal sales are saved on this device.`}
          {online && pending > 0 && <Button type="button" size="sm" variant="outline" className="ml-auto min-h-10" onClick={() => void sync()}>Sync now</Button>}
        </div>
      )}
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <h1 className="mr-auto min-w-0 basis-full truncate text-base font-semibold sm:basis-auto">{register.name}</h1>
        <Button type="button" variant="outline" size="sm" className="min-h-12" onClick={() => setDialog("staff")}><Users className="h-4 w-4 max-sm:hidden" aria-hidden="true" /><span className="max-w-24 truncate">{cashier ? cashier.name : "Cashier"}</span></Button>
        <Button type="button" variant="outline" size="sm" className="min-h-12" onClick={() => setDialog("parked")}><Archive className="h-4 w-4 max-sm:hidden" aria-hidden="true" />Parked</Button>
        <Button type="button" variant="outline" size="sm" className="min-h-12" onClick={() => setDialog("session")}><Wallet className="h-4 w-4 max-sm:hidden" aria-hidden="true" />Cash drawer</Button>
        <Button asChild variant="ghost" size="sm" className="min-h-12"><Link href="/pos/reports"><BarChart3 className="h-4 w-4 max-sm:hidden" aria-hidden="true" />Reports</Link></Button>
      </header>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="m-3">{notice.text}</Banner>}

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_380px]">
        <section aria-label="Products" className="flex min-h-0 flex-col gap-3 p-3 pb-24 lg:pb-3">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void lookupBarcode(scan);
              setScan("");
            }}
          >
            <div className="relative flex-1">
              <ScanLine className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input ref={scanRef} aria-label="Scan or type a barcode, then Enter" placeholder="Scan barcode…" value={scan} onChange={(e) => setScan(e.target.value)} className="h-12 pl-10" autoComplete="off" inputMode="text" />
            </div>
            <Button data-creates type="submit" variant="secondary" className="h-12">Add</Button>
            {canCamera && (
              <Button type="button" variant="outline" className="h-12 w-12" aria-label="Scan with camera" onClick={() => setDialog("camera")}><Camera className="h-5 w-5" aria-hidden="true" /></Button>
            )}
          </form>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input aria-label="Search products" placeholder="Search products" value={q} onChange={(e) => setQ(e.target.value)} className="h-12 pl-9" />
          </div>
          {categories.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Categories">
              {[null, ...categories].map((c) => (
                <button key={c ?? "all"} type="button" aria-pressed={category === c} onClick={() => setCategory(c)} className={`min-h-12 shrink-0 rounded-full border px-4 text-sm ${category === c ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}>{c ?? "All"}</button>
              ))}
            </div>
          )}
          {products.length === 0 ? (
            <Empty title={q ? "No matching products" : "No products to sell yet"} text={q ? "Nothing matches that search." : "Add products in Inventory and they appear here."} action={q ? <Button type="button" variant="outline" className="h-12" onClick={() => setQ("")}>Clear search</Button> : <Button asChild variant="outline" className="h-12"><Link href="/inventory">Open inventory</Link></Button>} />
          ) : (
            <ul className="grid grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3 xl:grid-cols-4" aria-label="Product grid">
              {tiles.map(({ key, product: p, choices }) => {
                const out = choices ? choices.every((c) => c.track_stock && (c.available ?? 0) <= 0) : p.track_stock && (p.available ?? 0) <= 0;
                const price = choices ? Math.min(...choices.map((c) => c.unit_price_minor)) : p.unit_price_minor;
                const varies = choices?.some((c) => c.unit_price_minor !== price) ?? false;
                return (
                  <li key={key}>
                    <button type="button" aria-haspopup={choices ? "dialog" : undefined} onClick={() => (choices ? void openChoices(p, choices) : addProduct(p))} className={`flex min-h-24 w-full flex-col justify-between rounded-xl border p-3 text-left active:scale-[0.98] motion-reduce:transform-none ${p.quick_key ? "border-primary/40 bg-primary/5" : "border-border"} ${out ? "opacity-60" : ""}`}>
                      <span className="line-clamp-2 text-sm font-medium">{choices ? (p.parent_name ?? p.name) : p.name}</span>
                      {/* Wraps: "from $22.00" and "Choose" do not fit side by side on a narrow tile. */}
                      <span className="mt-2 flex flex-wrap items-end justify-between gap-x-2 text-xs text-muted-foreground">
                        <span className="text-base font-semibold text-foreground tabular-nums">
                          {varies && <span className="me-1 text-xs font-normal text-muted-foreground">from</span>}
                          {formatMoney(price, p.currency)}
                        </span>
                        {choices ? <span>{out ? "Out" : "Choose"}</span> : p.track_stock && <span>{out ? "Out" : `${p.available} left`}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <aside aria-label="Current sale" className="hidden min-h-0 border-l border-border lg:block">{cartPanel}</aside>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background p-3 lg:hidden">
        <Button type="button" className="h-14 w-full text-base" onClick={() => setSheet(true)}>
          <ShoppingCart className="h-5 w-5" aria-hidden="true" />
          {count} item{count === 1 ? "" : "s"} · {m(totals.total_minor)}
        </Button>
      </div>
      {sheet && (
        <CartSheet onClose={() => setSheet(false)}>{cartPanel}</CartSheet>
      )}

      {dialog === "tender" && (
        <TenderDialog
          currency={currency}
          quote={quote}
          quoting={quoting}
          online={online}
          rounding={rounding}
          busy={busy}
          error={tenderError}
          allowPoints={Boolean(customer)}
          pointsBalance={customer?.points ?? 0}
          voucherCodes={voucherCodes}
          points={points}
          onDiscounts={(codes, pts) => void requote(codes, pts)}
          onCharge={(t) => void charge(t)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "approval" && pendingTenders && (
        <ManagerApproval
          onClose={() => setDialog("tender")}
          onApprove={(a) => {
            setDialog("tender");
            void charge(pendingTenders, a);
          }}
        />
      )}
      {dialog === "discount" && (
        <DiscountDialog
          currency={currency}
          item={editing}
          cartDiscount={cartDiscount}
          onClose={() => { setDialog(null); refocus(); }}
          onSave={(patch) => {
            if (editing) setCart((c) => c.map((x) => (x.key === editing.key ? { ...x, ...patch } : x)));
            else setCartDiscount(patch.discount ?? null);
            setDialog(null);
            refocus();
          }}
        />
      )}
      {chooser && (
        <Dialog title={chooser.name} onClose={() => setChooser(null)}>
          <ul className="grid gap-2 sm:grid-cols-2" aria-label={`Choices for ${chooser.name}`}>
            {chooser.choices.map((c) => {
              const out = c.track_stock && (c.available ?? 0) <= 0;
              return (
                <li key={c.id}>
                  <button type="button" onClick={() => { setChooser(null); addProduct(c); }} className={`flex min-h-16 w-full items-center justify-between gap-3 rounded-xl border border-border p-3 text-left active:scale-[0.98] motion-reduce:transform-none ${out ? "opacity-60" : ""}`}>
                    <span className="min-w-0 break-words text-sm font-medium">{c.option_label || c.name}</span>
                    <span className="shrink-0 text-right text-xs text-muted-foreground">
                      <span className="block text-base font-semibold text-foreground tabular-nums">{formatMoney(c.unit_price_minor, c.currency)}</span>
                      {c.track_stock && <span>{out ? "Out" : `${c.available} left`}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </Dialog>
      )}
      {dialog === "customer" && <CustomerDialog currency={currency} onClose={() => setDialog(null)} onPick={(c) => { setCustomer(c); setDialog(null); }} />}
      {dialog === "parked" && <ParkedDialog registerId={register.id} currency={currency} onClose={() => setDialog(null)} onResume={resume} />}
      {dialog === "staff" && (
        <StaffDialog
          current={cashier}
          onClose={() => setDialog(null)}
          onSignedIn={(c) => {
            setCashier(c);
            try {
              if (c) safeStorage("session")?.setItem(CASHIER_KEY, JSON.stringify(c));
              else safeStorage("session")?.removeItem(CASHIER_KEY);
            } catch {
              /* ignore */
            }
            setDialog(null);
          }}
        />
      )}
      {dialog === "camera" && <CameraScanner onClose={() => setDialog(null)} onCode={(c) => { setDialog(null); void lookupBarcode(c); }} />}
      {dialog === "session" && (
        <SessionDrawer
          sessionId={session.id}
          currency={currency}
          staffToken={cashier?.token ?? null}
          onClose={() => setDialog(null)}
          onClosed={(r) => {
            setZReport(r);
            setSession(null);
            setDialog("zreport");
          }}
        />
      )}
      {dialog === "zreport" && zReport && <ZReportDialog report={zReport} onClose={() => setDialog(null)} />}
      {done && <SuccessDialog done={done} currency={currency} onClose={() => { setDone(null); refocus(); }} />}
    </div>
  );
}

/* ── register + session ─────────────────────────────────────────────────── */

function RegisterPicker({ registers, onPick, onCreated }: { registers: RegisterDTO[]; onPick: (r: RegisterDTO) => void; onCreated: (r: RegisterDTO) => void }) {
  const [name, setName] = useState("");
  const [locations, setLocations] = useState<Array<{ id: string; name: string }>>([]);
  const [location, setLocation] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void posFetch<{ locations: Array<{ id: string; name: string }> }>("/api/locations").then((r) => setLocations(r.locations)).catch(() => undefined);
  }, []);
  const create = async () => {
    try {
      const r = await posFetch<{ register: RegisterDTO }>("/api/pos/registers", { json: { name: name.trim(), ...(location ? { location_id: location } : {}) } });
      onCreated(r.register);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the register");
    }
  };
  return (
    <div className="mx-auto max-w-lg space-y-6 p-4">
      <h1 className="text-xl font-semibold">Choose a register</h1>
      {registers.length > 0 && (
        <ul className="grid gap-2">
          {registers.map((r) => (
            <li key={r.id}><Button type="button" variant="outline" className="h-14 w-full justify-start text-base" onClick={() => onPick(r)}>{r.name}</Button></li>
          ))}
        </ul>
      )}
      <form className="space-y-3 rounded-xl border border-border p-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <h2 className="font-medium">New register</h2>
        {error && <Banner tone="error">{error}</Banner>}
        <label className="block text-sm" htmlFor="pos-new-reg">Name</label>
        <Input id="pos-new-reg" value={name} onChange={(e) => setName(e.target.value)} placeholder="Front counter" className="h-12" required />
        {locations.length > 0 && (
          <>
            <label className="block text-sm" htmlFor="pos-new-loc">Sells stock from</label>
            <Select id="pos-new-loc" value={location} onChange={(e) => setLocation(e.target.value)} className="h-12">
              <option value="">Default location</option>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
          </>
        )}
        <Button data-creates type="submit" className="h-12 w-full" disabled={!name.trim()}>Create register</Button>
      </form>
    </div>
  );
}

function OpenSession({ register, registers, onSwitch, onOpened }: { register: RegisterDTO; registers: RegisterDTO[]; onSwitch: (r: RegisterDTO | null) => void; onOpened: (s: SessionDTO) => void }) {
  const [float, setFloat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const open = async () => {
    try {
      const r = await posFetch<{ session: SessionDTO }>("/api/pos/sessions", { json: { register_id: register.id, opening_float_minor: parseAmount(float || "0", register.currency) ?? 0 } });
      onOpened(r.session);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the till");
    }
  };
  return (
    <form className="mx-auto max-w-md space-y-4 p-4" onSubmit={(e) => { e.preventDefault(); void open(); }}>
      <h1 className="text-xl font-semibold">Open {register.name}</h1>
      {error && <Banner tone="error">{error}</Banner>}
      <label className="block text-sm" htmlFor="pos-float">Opening cash in the drawer</label>
      <Input id="pos-float" inputMode="decimal" value={float} onChange={(e) => setFloat(e.target.value)} placeholder={minorPlaceholder(register.currency)} className="h-14 text-lg" />
      <Button type="submit" className="h-14 w-full text-base">Open till</Button>
      {registers.length > 1 && <Button type="button" variant="ghost" className="h-12 w-full" onClick={() => onSwitch(null)}>Switch register</Button>}
      <Button asChild variant="ghost" className="h-12 w-full"><Link href="/pos/reports"><BarChart3 className="h-4 w-4" aria-hidden="true" />Past sales and reports</Link></Button>
    </form>
  );
}

/* ── dialogs ────────────────────────────────────────────────────────────── */

function DiscountDialog({ currency, item, cartDiscount, onClose, onSave }: { currency: string; item: CartItem | null; cartDiscount: DiscountSpec | null; onClose: () => void; onSave: (p: Partial<CartItem>) => void }) {
  const current = item ? item.discount : cartDiscount;
  const [type, setType] = useState<"percent" | "amount">(current?.type ?? "percent");
  const [value, setValue] = useState(current ? (current.type === "amount" ? minorToText(current.value, currency) : String(current.value)) : "");
  const [price, setPrice] = useState(item?.override_minor !== null && item?.override_minor !== undefined ? minorToText(item.override_minor, currency) : "");
  const [note, setNote] = useState(item?.note ?? "");
  const save = () => {
    const v = type === "percent" ? Number(value) : parseAmount(value, currency);
    const discount: DiscountSpec | null = value.trim() && v && v > 0 ? { type, value: type === "percent" ? Math.min(100, v) : v } : null;
    const override = price.trim() ? parseAmount(price, currency) : null;
    onSave(item ? { discount, override_minor: override, note: note.trim() || null } : { discount });
  };
  return (
    <Dialog title={item ? item.name : "Cart discount"} description={item ? `List price ${formatMoney(item.unit_minor, currency)}` : "Applied after line discounts, before tax"} onClose={onClose} size="sm">
      <div className="space-y-3">
        <div role="radiogroup" aria-label="Discount type" className="grid grid-cols-2 gap-2">
          {(["percent", "amount"] as const).map((t) => (
            <button key={t} type="button" role="radio" aria-checked={type === t} onClick={() => setType(t)} className={`min-h-12 rounded-lg border ${type === t ? "border-primary bg-primary/10" : "border-border"}`}>{t === "percent" ? "Percent %" : "Amount"}</button>
          ))}
        </div>
        <label className="block text-sm" htmlFor="pos-disc">Discount</label>
        <Input id="pos-disc" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} className="h-12" />
        {item && item.product_id && (
          <>
            <label className="block text-sm" htmlFor="pos-override">Price override (needs a manager)</label>
            <Input id="pos-override" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder={minorToText(item.unit_minor, currency)} className="h-12" />
          </>
        )}
        {item && (
          <>
            <label className="block text-sm" htmlFor="pos-note">Note</label>
            <Input id="pos-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className="h-12" />
          </>
        )}
        <p className="text-xs text-muted-foreground">Large discounts and price overrides ask for a manager PIN when you charge.</p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" className="h-12" onClick={() => onSave(item ? { discount: null, override_minor: null, note: null } : { discount: null })}>Clear</Button>
        <Button type="button" className="h-12" onClick={save}>Save</Button>
      </DialogFooter>
    </Dialog>
  );
}

function CustomerDialog({ currency, onClose, onPick }: { currency: string; onClose: () => void; onPick: (c: PosCustomer) => void }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<PosCustomer[]>([]);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (q.trim().length < 2) return setRows([]);
    const t = setTimeout(() => void posFetch<{ customers: PosCustomer[] }>(`/api/pos/customers?q=${encodeURIComponent(q.trim())}`).then((r) => setRows(r.customers)).catch(() => undefined), 250);
    return () => clearTimeout(t);
  }, [q]);
  const create = async () => {
    try {
      const r = await posFetch<{ customer: PosCustomer }>("/api/pos/customers", { json: { name: name.trim(), ...(email.trim() ? { email: email.trim() } : {}), ...(phone.trim() ? { phone: phone.trim() } : {}) } });
      onPick(r.customer);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the customer");
    }
  };
  return (
    <Dialog title="Customer" onClose={onClose}>
      {error && <Banner tone="error">{error}</Banner>}
      {!creating ? (
        <div className="space-y-3">
          <Input aria-label="Search customers by name, email or phone" placeholder="Name, email or phone" value={q} onChange={(e) => setQ(e.target.value)} className="h-12" />
          <ul className="divide-y divide-border">
            {rows.map((c) => (
              <li key={c.id}>
                <button type="button" className="flex min-h-14 w-full items-center justify-between gap-2 px-2 text-left" onClick={() => onPick(c)}>
                  <span><span className="block font-medium">{c.name}</span><span className="block text-xs text-muted-foreground">{c.email ?? c.phone ?? ""}</span></span>
                  <span className="text-right text-xs text-muted-foreground">{c.points} pts<br />{formatMoney(c.store_credit_minor, currency)} credit</span>
                </button>
              </li>
            ))}
          </ul>
          <Button data-creates type="button" variant="outline" className="h-12 w-full" onClick={() => { setCreating(true); setName(q); }}>New customer</Button>
        </div>
      ) : (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <label className="block text-sm" htmlFor="pos-c-name">Name</label>
          <Input id="pos-c-name" value={name} onChange={(e) => setName(e.target.value)} required className="h-12" />
          <label className="block text-sm" htmlFor="pos-c-email">Email</label>
          <Input id="pos-c-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="h-12" />
          <label className="block text-sm" htmlFor="pos-c-phone">Phone</label>
          <Input id="pos-c-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className="h-12" />
          <DialogFooter>
            <Button type="button" variant="outline" className="h-12" onClick={() => setCreating(false)}>Back</Button>
            <Button type="submit" className="h-12" disabled={!name.trim()}>Save customer</Button>
          </DialogFooter>
        </form>
      )}
    </Dialog>
  );
}

function ParkedDialog({ registerId, currency, onClose, onResume }: { registerId: string; currency: string; onClose: () => void; onResume: (p: ParkedSale) => void }) {
  const [rows, setRows] = useState<ParkedSale[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    void posFetch<{ parked: ParkedSale[] }>(`/api/pos/sales/park?register_id=${encodeURIComponent(registerId)}`)
      .then((r) => setRows(r.parked))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load parked sales"));
  }, [registerId]);
  useEffect(load, [load]);
  const discard = async (p: ParkedSale) => {
    if (!(await confirmDialog({ title: "Discard this parked sale?", body: `${p.label ?? `${p.lines} item${p.lines === 1 ? "" : "s"}`} for ${formatMoney(p.total_minor, currency)} will be removed. This cannot be undone.`, confirmLabel: "Discard", tone: "danger" }))) return;
    try {
      await posFetch(`/api/pos/sales/${p.id}`, { method: "DELETE" });
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not discard the sale");
    }
  };
  return (
    <Dialog title="Parked sales" onClose={onClose}>
      {error ? <ErrorState message={error} onRetry={load} /> : !rows ? <Loading /> : rows.length === 0 ? <Empty title="Nothing parked" text="Park a sale to serve the next customer and come back to it." /> : (
        <ul className="divide-y divide-border">
          {rows.map((p) => (
            <li key={p.id} className="flex items-center gap-2 py-2">
              <button type="button" className="min-h-14 flex-1 text-left" onClick={() => onResume(p)}>
                <span className="block font-medium">{p.label ?? `${p.lines} item${p.lines === 1 ? "" : "s"}`}</span>
                <span className="block text-xs text-muted-foreground">{new Date(p.created_at).toLocaleTimeString()} · {formatMoney(p.total_minor, currency)}</span>
              </button>
              <Button type="button" variant="ghost" className="h-12 w-12" aria-label="Discard parked sale" onClick={() => void discard(p)}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function PinPad({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-2">
      <p className="text-center text-2xl tracking-[0.5em]" aria-live="polite" aria-label={`${value.length} digits entered`}>{"•".repeat(value.length) || " "}</p>
      <div className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0", "⌫"].map((d) => (
          <button key={d} type="button" className="min-h-14 rounded-lg border border-border text-xl" aria-label={d === "C" ? "Clear" : d === "⌫" ? "Delete digit" : d} onClick={() => onChange(d === "C" ? "" : d === "⌫" ? value.slice(0, -1) : value.length < 6 ? value + d : value)}>{d}</button>
        ))}
      </div>
    </div>
  );
}

function useStaffList() {
  const [staff, setStaff] = useState<StaffOption[] | null>(null);
  useEffect(() => {
    void posFetch<{ staff: StaffOption[] }>("/api/pos/staff-pin").then((r) => setStaff(r.staff.filter((s) => s.has_pin))).catch(() => setStaff([]));
  }, []);
  return staff;
}

function StaffDialog({ current, onClose, onSignedIn }: { current: Cashier | null; onClose: () => void; onSignedIn: (c: Cashier | null) => void }) {
  const staff = useStaffList();
  const [who, setWho] = useState<string>("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    try {
      const r = await posFetch<{ staff: { id: string; name: string; manager: boolean }; token: string }>("/api/pos/staff-pin", { json: { staff_id: who, pin } });
      onSignedIn({ ...r.staff, token: r.token });
    } catch (err) {
      setPin("");
      setError(err instanceof Error ? err.message : "Wrong PIN");
    }
  };
  return (
    <Dialog title="Switch cashier" description={current ? `Signed in: ${current.name}` : "Pick your name and enter your PIN"} onClose={onClose} size="sm">
      {error && <Banner tone="error">{error}</Banner>}
      {!staff ? <Loading /> : staff.length === 0 ? <Empty title="No PINs set" text="A manager can set staff PINs from the POS reports page." /> : (
        <div className="space-y-3">
          <Select aria-label="Staff member" value={who} onChange={(e) => setWho(e.target.value)} className="h-12">
            <option value="">Choose…</option>
            {staff.map((s) => <option key={s.id} value={s.id}>{s.name}{s.manager ? " (manager)" : ""}</option>)}
          </Select>
          <PinPad value={pin} onChange={setPin} />
        </div>
      )}
      <DialogFooter>
        {current && <Button type="button" variant="outline" className="h-12" onClick={() => onSignedIn(null)}>Sign out</Button>}
        <Button type="button" className="h-12" disabled={!who || pin.length < 4} onClick={() => void submit()}>Sign in</Button>
      </DialogFooter>
    </Dialog>
  );
}

function ManagerApproval({ onClose, onApprove }: { onClose: () => void; onApprove: (a: { staff_id: string; pin: string }) => void }) {
  const staff = useStaffList();
  const managers = (staff ?? []).filter((s) => s.manager);
  const [who, setWho] = useState("");
  const [pin, setPin] = useState("");
  return (
    <Dialog title="Manager approval" description="This discount or price change needs a manager." onClose={onClose} size="sm">
      {!staff ? <Loading /> : managers.length === 0 ? <Empty title="No manager PINs" text="Ask a workspace manager to set a manager PIN, or sign in as a manager." /> : (
        <div className="space-y-3">
          <Select aria-label="Manager" value={who} onChange={(e) => setWho(e.target.value)} className="h-12">
            <option value="">Choose manager…</option>
            {managers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <PinPad value={pin} onChange={setPin} />
        </div>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" className="h-12" onClick={onClose}>Cancel</Button>
        <Button type="button" className="h-12" disabled={!who || pin.length < 4} onClick={() => onApprove({ staff_id: who, pin })}>Approve</Button>
      </DialogFooter>
    </Dialog>
  );
}

interface DetectedCode { rawValue: string }
interface BarcodeDetectorLike { detect(source: HTMLVideoElement): Promise<DetectedCode[]> }
type BarcodeDetectorCtor = new (opts?: { formats?: string[] }) => BarcodeDetectorLike;

/** Camera scanning via the BarcodeDetector API (only offered when the browser has it). */
function CameraScanner({ onClose, onCode }: { onClose: () => void; onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    const Ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
    if (!Ctor || !navigator.mediaDevices?.getUserMedia) {
      setError("Camera scanning is not supported on this device");
      return;
    }
    const detector = new Ctor({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code"] });
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        while (!stop) {
          const codes = await detector.detect(video.current).catch(() => [] as DetectedCode[]);
          if (codes[0]?.rawValue) {
            onCode(codes[0].rawValue);
            return;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch {
        setError("Could not open the camera");
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onCode]);
  return (
    <Dialog title="Scan with camera" onClose={onClose}>
      {error ? <Banner tone="error">{error}</Banner> : <video ref={video} className="aspect-video w-full rounded-lg bg-black" muted playsInline aria-label="Camera preview" />}
    </Dialog>
  );
}

function SuccessDialog({ done, currency, onClose }: { done: Done; currency: string; onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [giftEmail, setGiftEmail] = useState("");
  const [giftSent, setGiftSent] = useState<string | null>(null);
  const m = (v: number) => formatMoney(v, currency);
  const sale = done.sale;
  const cards = done.gift_cards ?? [];
  const sendGift = async (code: string) => {
    if (!sale || !giftEmail.includes("@")) return setGiftSent("Enter an email address");
    try {
      await posFetch<{ ok: boolean }>(`/api/pos/sales/${sale.id}/gift-card/email`, { json: { code, to: giftEmail.trim() } });
      setGiftSent(`Gift card code sent to ${giftEmail.trim()}`);
    } catch (err) {
      setGiftSent(err instanceof Error ? err.message : "Could not send");
    }
  };
  const send = async () => {
    if (!sale) return;
    try {
      const r = await posFetch<{ to: string }>(`/api/pos/sales/${sale.id}/receipt/email`, { json: { channel: email.includes("@") || !email.trim() ? "email" : "sms", ...(email.trim() ? { to: email.trim() } : {}) } });
      setSent(`Receipt sent to ${r.to}`);
    } catch (err) {
      setSent(err instanceof Error ? err.message : "Could not send");
    }
  };
  return (
    <Dialog title={done.offline ? "Saved offline" : "Sale complete"} description={sale?.number ?? (done.offline ? "Will sync when back online" : undefined)} onClose={onClose}>
      <div className="space-y-4 text-center">
        <p className="text-sm text-muted-foreground">Total {m(done.total_minor)}</p>
        <p className="text-4xl font-bold tabular-nums" aria-live="assertive">{done.change_minor > 0 ? `Change ${m(done.change_minor)}` : "No change due"}</p>
        {sale && (
          <>
            <div className="flex flex-wrap justify-center gap-2">
              <Button type="button" variant="outline" className="h-12" onClick={() => window.print()}>Print receipt</Button>
              <Button asChild variant="outline" className="h-12"><a href={`/api/pos/sales/${sale.id}/receipt`} target="_blank" rel="noopener noreferrer">PDF</a></Button>
            </div>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
              <Input aria-label="Email or phone for the receipt" placeholder="Email or phone (blank = customer)" value={email} onChange={(e) => setEmail(e.target.value)} className="h-12" />
              <Button type="submit" variant="secondary" className="h-12">Send</Button>
            </form>
            {sent && <p className="text-sm" role="status">{sent}</p>}
            {cards.length === 0 && sale.items.some((l) => l.gift_card) && (
              <p className="rounded-lg border border-border p-3 text-left text-sm" role="alert">
                This sale included a gift card, but its code did not reach this screen (the sale had already been saved). A code cannot be looked up again. Void that card under Engagement, gift cards, then issue a new one there for the same amount. Do not charge the customer again.
              </p>
            )}
            {cards.length > 0 && (
              <section className="rounded-lg border border-border p-3 text-left" aria-label="Gift cards sold">
                <h3 className="text-sm font-semibold">Gift card{cards.length === 1 ? "" : "s"} sold</h3>
                <p className="text-xs text-muted-foreground">The code is shown only now. Print it on the receipt, hand it over or email it. It cannot be looked up later.</p>
                <ul className="mt-2 space-y-1">
                  {cards.map((c) => (
                    <li key={c.card_id} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-base tracking-wide">{c.code ?? `•••• ${c.last4}`}</span>
                      <span className="tabular-nums">{m(c.amount_minor)}</span>
                      {c.code && <Button type="button" size="sm" variant="outline" onClick={() => void sendGift(c.code as string)}>Email this code</Button>}
                    </li>
                  ))}
                </ul>
                <Input aria-label="Email address for the gift card code" type="email" inputMode="email" placeholder={cards[0]?.emailed_to ?? "Email address"} value={giftEmail} onChange={(e) => setGiftEmail(e.target.value)} className="mt-2 h-12" />
                {cards[0]?.emailed_to && <p className="mt-1 text-xs text-muted-foreground">Already emailed to {cards[0].emailed_to}.</p>}
                {giftSent && <p className="mt-1 text-sm" role="status">{giftSent}</p>}
              </section>
            )}
            <div id="pos-receipt" aria-hidden="true">
              <p>{sale.number}</p>
              {sale.items.map((l, i) => <p key={i}>{l.qty} x {l.name} {m(l.gross_minor - l.line_discount_minor)}</p>)}
              {sale.discount_minor > 0 && <p>Discounts -{m(sale.discount_minor)}</p>}
              <p>Tax {m(sale.tax_minor)}</p>
              {sale.tip_minor > 0 && <p>Tip {m(sale.tip_minor)}</p>}
              <p>TOTAL {m(sale.total_minor)}</p>
              {sale.payments.map((p) => <p key={p.id}>{METHOD_LABEL[p.method] ?? p.method} {m(p.tendered_minor ?? p.amount_minor)}</p>)}
              {sale.change_minor > 0 && <p>Change {m(sale.change_minor)}</p>}
              {cards.map((c) => <p key={c.card_id}>GIFT CARD {c.code ?? `•••• ${c.last4}`} {m(c.amount_minor)}</p>)}
              <p>{new Date(sale.completed_at ?? sale.created_at).toLocaleString()}</p>
            </div>
          </>
        )}
      </div>
      <DialogFooter>
        <Button data-creates type="button" className="h-14 w-full text-base sm:w-auto" onClick={onClose}>New sale</Button>
      </DialogFooter>
    </Dialog>
  );
}

function ZReportDialog({ report, onClose }: { report: SessionReport; onClose: () => void }) {
  const m = (v: number) => formatMoney(v, report.currency);
  return (
    <Drawer labelledBy="pos-z-title" onClose={onClose} header={<h2 id="pos-z-title" className="min-w-0 text-lg font-semibold">End of day (Z report) · {report.session.register_name}</h2>}>
      <style>{PRINT_CSS.replace(/#pos-receipt/g, "#pos-z")}</style>
      <div id="pos-z" className="space-y-3 text-sm">
        <ZReportBody report={report} m={m} />
      </div>
      <div className="pt-4"><Button type="button" variant="outline" className="h-12 w-full" onClick={() => window.print()}>Print</Button></div>
    </Drawer>
  );
}

export function ZReportBody({ report, m }: { report: SessionReport; m: (v: number) => string }) {
  return (
    <>
      <p className="text-muted-foreground">{new Date(report.session.opened_at).toLocaleString()} → {report.session.closed_at ? new Date(report.session.closed_at).toLocaleString() : "open"}</p>
      <dl className="grid grid-cols-2 gap-y-1">
        <dt>Sales</dt><dd className="text-right tabular-nums">{report.sales.count} · {m(report.sales.gross_minor)}</dd>
        <dt>Discounts</dt><dd className="text-right tabular-nums">{m(report.sales.discount_minor)}</dd>
        <dt>Tax</dt><dd className="text-right tabular-nums">{m(report.sales.tax_minor)}</dd>
        <dt>Tips</dt><dd className="text-right tabular-nums">{m(report.sales.tip_minor)}</dd>
        <dt>Refunds</dt><dd className="text-right tabular-nums">{report.refunds.count} · -{m(report.refunds.amount_minor)}</dd>
        <dt>Voids</dt><dd className="text-right tabular-nums">{report.sales.voided_count} · {m(report.sales.voided_minor)}</dd>
        <dt className="font-semibold">Net</dt><dd className="text-right font-semibold tabular-nums">{m(report.net_minor)}</dd>
      </dl>
      <h3 className="font-medium">Payments by method</h3>
      <ul>{report.tenders.map((t) => <li key={t.method} className="flex justify-between"><span>{METHOD_LABEL[t.method] ?? t.method} ({t.count})</span><span className="tabular-nums">{m(t.amount_minor)}{t.refunded_minor ? ` / -${m(t.refunded_minor)}` : ""}</span></li>)}</ul>
      <h3 className="font-medium">Tax by rate</h3>
      <ul>{report.tax.map((t) => <li key={`${t.name}${t.rate_bp}`} className="flex justify-between"><span>{t.name} ({t.rate_bp / 100}%)</span><span className="tabular-nums">{m(t.tax_minor)}</span></li>)}</ul>
      <h3 className="font-medium">Staff</h3>
      <ul>{report.staff.map((s) => <li key={s.staff_id ?? "none"} className="flex justify-between"><span>{s.name} ({s.count})</span><span className="tabular-nums">{m(s.total_minor)}</span></li>)}</ul>
      <h3 className="font-medium">Cash</h3>
      <dl className="grid grid-cols-2 gap-y-1">
        <dt>Expected</dt><dd className="text-right tabular-nums">{m(report.session.expected_cash_minor)}</dd>
        <dt>Counted</dt><dd className="text-right tabular-nums">{report.session.counted_cash_minor === null ? "–" : m(report.session.counted_cash_minor)}</dd>
        <dt className="font-semibold">Over or short</dt><dd className="text-right font-semibold tabular-nums">{report.session.variance_minor === null ? "–" : m(report.session.variance_minor)}</dd>
      </dl>
    </>
  );
}

/** Phone cart: a modal sheet with the focus kept inside. */
function CartSheet({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useModal(ref, onClose, { initialFocus: "container" });
  return (
    <div className="fixed inset-0 z-40 lg:hidden">
      <button type="button" tabIndex={-1} className="absolute inset-0 bg-black/40" aria-label="Close cart" onClick={onClose} />
      <div ref={ref} role="dialog" aria-modal="true" aria-label="Cart" tabIndex={-1} className="absolute inset-x-0 bottom-0 flex max-h-[88dvh] flex-col rounded-t-2xl bg-background shadow-xl outline-none">
        <div className="flex items-center justify-between border-b border-border px-3 py-1">
          <span className="font-semibold">Current sale</span>
          <CloseButton onClick={onClose} label="Close cart" />
        </div>
        {children}
      </div>
    </div>
  );
}
