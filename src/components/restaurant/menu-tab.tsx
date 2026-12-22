"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Empty, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { fmtMinorMoney } from "@/lib/money/minor";
import type { MenuItemDTO } from "@/lib/restaurant/menu";
import { ALLERGENS, DIETARY, MAX_COURSE } from "@/lib/restaurant/pure.shared";
import { clock, SetupForm, SetupList, type FieldDef, type Opt, type Rec } from "./setup-list";
import { errText, label, rfetch, type MenuPayload, type Notify } from "./shared";

export function MenuTab({ menu, reload, canFloor, canSetup, notify }: { menu: MenuPayload | null; reload: () => Promise<void>; canFloor: boolean; canSetup: boolean; notify: Notify }) {
  const [products, setProducts] = useState<Opt[]>([]);
  const [stations, setStations] = useState<Opt[]>([]);
  const [edit, setEdit] = useState<{ record: Rec | null; section: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const loadLists = useCallback(async () => {
    if (!canSetup) return;
    const [p, s] = await Promise.all([
      rfetch<{ products: Array<{ id: string; name: string; sku: string | null }> }>("/api/products?limit=500").catch(() => ({ products: [] })),
      rfetch<{ records: Rec[] }>("/api/restaurant/setup/stations").catch(() => ({ records: [] as Rec[] })),
    ]);
    setProducts(p.products.map((x) => ({ id: x.id, label: x.sku ? `${x.name} (${x.sku})` : x.name })));
    setStations(s.records.map((r) => ({ id: r.id, label: String(r.name) })));
  }, [canSetup]);
  useEffect(() => {
    void loadLists();
  }, [loadLists]);
  if (!menu) return <Loading label="Loading the menu…" />;

  const sections: Opt[] = menu.menus.flatMap((m) => m.sections.map((s) => ({ id: s.id, label: `${m.name}: ${s.name}` })));
  const groups: Opt[] = menu.groups.map((g) => ({ id: g.id, label: g.name }));
  const changed = () => {
    void reload();
    void loadLists();
  };
  async function soldOut(i: MenuItemDTO) {
    setBusy(i.id);
    try {
      await rfetch(`/api/restaurant/menu/items/${i.id}/sold-out`, { json: { sold_out: !i.sold_out } });
      await reload();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(null);
    }
  }
  async function openItem(i: MenuItemDTO) {
    try {
      const all = await rfetch<{ records: Rec[] }>("/api/restaurant/setup/items");
      const record = all.records.find((r) => r.id === i.id);
      if (record) setEdit({ record, section: i.section_id });
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }
  async function removeItem(i: MenuItemDTO) {
    if (!(await confirmDialog({ title: `Remove ${i.name} from the menu?`, confirmLabel: "Remove", tone: "danger" }))) return;
    try {
      await rfetch(`/api/restaurant/setup/items/${i.id}`, { method: "DELETE" });
      await reload();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }
  const itemFields: FieldDef[] = [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "product_id", label: "Product", type: "select", options: products, required: true, empty: "Choose a product", hint: "Stock, tax and the recipe come from it" },
    { name: "section_id", label: "Section", type: "select", options: sections, required: true, empty: "Choose a section" },
    { name: "station_id", label: "Kitchen station", type: "select", options: stations },
    { name: "price_minor", label: "Menu price", type: "money", optional: true, hint: "Empty uses the product price" },
    { name: "happy_price_minor", label: "Happy hour price", type: "money", optional: true },
    { name: "course", label: "Course", type: "number", initial: 1, min: 1, max: MAX_COURSE },
    { name: "sort", label: "Position in list", type: "number", initial: 0, min: 0 },
    { name: "description", label: "Description", type: "textarea" },
    { name: "group_ids", label: "Options", type: "multi", options: groups },
    { name: "allergens", label: "Allergens", type: "multi", options: ALLERGENS.map((a) => ({ id: a, label: label(a) })) },
    { name: "dietary", label: "Dietary tags", type: "multi", options: DIETARY.map((d) => ({ id: d, label: label(d) })) },
    { name: "active", label: "On the menu", type: "bool", initial: true },
  ];
  const common = { currency: menu.currency, canEdit: canSetup, notify, onChanged: changed, products };
  const window = (r: Rec) => `${clock(Number(r.start_min))} to ${clock(Number(r.end_min))}`;

  return (
    <div className="space-y-6">
      {menu.menus.length === 0 && (canSetup
        ? <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">To build your menu: add a menu (for example Lunch) below, add a section to it (for example Mains), then add items linked to your products.</p>
        : <Empty title="No menu yet" text="Ask the owner to set up the menu." />)}
      {menu.menus.map((m) => (
        <section key={m.id} aria-label={m.name}>
          <h2 className="mb-2 flex items-center gap-2 font-semibold"><span dir="auto">{m.name}</span> <Pill tone={m.open_now ? "success" : "neutral"}>{m.open_now ? "Serving now" : "Not now"}</Pill></h2>
          {m.sections.map((s) => (
            <div key={s.id} className="mb-4 rounded-lg border border-border bg-card p-3">
              <div className="mb-1 flex items-center justify-between gap-2"><h3 className="font-medium" dir="auto">{s.name}</h3>{canSetup && <Button size="sm" variant="outline" touch onClick={() => setEdit({ record: null, section: s.id })}><Plus className="h-4 w-4" aria-hidden /> Add item</Button>}</div>
              {s.items.length === 0 ? <p className="py-3 text-sm text-muted-foreground">No items in this section</p> : (
                <ul className="divide-y divide-border text-sm">
                  {s.items.map((i) => (
                    <li key={i.id} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p><span className={i.active ? "font-medium" : "font-medium opacity-60"} dir="auto">{i.name}</span> <span className="tabular-nums">{fmtMinorMoney(i.price_minor, i.currency)}</span> {i.happy && <Pill tone="success">{i.happy}</Pill>} {i.sold_out && <Pill tone="danger">Sold out</Pill>} {!i.active && <Pill>Hidden</Pill>} {i.blocked && <Pill tone="warning">{i.blocked}</Pill>}</p>
                        <p className="text-xs text-muted-foreground">Course {i.course}{i.dietary.length > 0 ? ` · ${i.dietary.map(label).join(", ")}` : ""}{i.allergens.length > 0 ? ` · Contains ${i.allergens.join(", ")}` : ""}</p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {canFloor && <Button size="sm" variant={i.sold_out ? "default" : "outline"} touch disabled={busy === i.id} aria-pressed={i.sold_out} onClick={() => void soldOut(i)}>{i.sold_out ? "Back in stock" : "Mark sold out"}</Button>}
                        {canSetup && <Button size="sm" variant="ghost" touch aria-label={`Edit ${i.name}`} onClick={() => void openItem(i)}><Pencil className="h-4 w-4" aria-hidden /></Button>}
                        {canSetup && <Button size="sm" variant="ghost" touch aria-label={`Remove ${i.name}`} onClick={() => void removeItem(i)}><Trash2 className="h-4 w-4" aria-hidden /></Button>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </section>
      ))}
      {canSetup && (
        <div className="grid gap-4 lg:grid-cols-2">
          <SetupList {...common} entity="menus" title="Menus" noun="menu" describe={window} fields={[{ name: "name", label: "Name", type: "text", required: true }, { name: "sort", label: "Position in list", type: "number", initial: 0, min: 0 }, { name: "start_min", label: "From", type: "time", initial: 0 }, { name: "end_min", label: "Until", type: "time", initial: 0, hint: "Same as From means all day" }, { name: "days", label: "Days", type: "days" }, { name: "qr", label: "Show to guests by table code", type: "bool", initial: true }, { name: "active", label: "In use", type: "bool", initial: true }]} />
          <SetupList {...common} entity="sections" title="Sections" noun="section" describe={(r) => menu.menus.find((m) => m.id === r.menu_id)?.name ?? ""} fields={[{ name: "name", label: "Name", type: "text", required: true }, { name: "menu_id", label: "Menu", type: "select", required: true, options: menu.menus.map((m) => ({ id: m.id, label: m.name })) }, { name: "sort", label: "Position in list", type: "number", initial: 0, min: 0 }]} />
          <SetupList {...common} entity="modifier-groups" title="Options" noun="option group" describe={(r) => `${r.required ? "required" : "optional"}, ${(r.options as unknown[]).length} choices`} fields={[{ name: "name", label: "Name", type: "text", required: true }, { name: "sort", label: "Position in list", type: "number", initial: 0, min: 0 }, { name: "required", label: "Guests must choose", type: "bool", initial: false }, { name: "min_choices", label: "At least", type: "number", initial: 0, min: 0 }, { name: "max_choices", label: "At most", type: "number", initial: 1, min: 0, hint: "0 means no limit" }, { name: "options", label: "Choices", type: "options" }]} />
          <SetupList {...common} entity="happy-hours" title="Happy hours" noun="happy hour" text="An item's own happy hour price wins; otherwise the percentage applies to the chosen sections (none chosen means all)." describe={(r) => `${window(r)}${Number(r.percent_off) > 0 ? `, ${String(r.percent_off)}% off` : ""}`} fields={[{ name: "name", label: "Name", type: "text", required: true }, { name: "percent_off", label: "Percent off", type: "number", initial: 0, min: 0, max: 100 }, { name: "start_min", label: "From", type: "time", initial: 960 }, { name: "end_min", label: "Until", type: "time", initial: 1080 }, { name: "days", label: "Days", type: "days" }, { name: "section_ids", label: "Sections", type: "multi", options: sections }, { name: "active", label: "In use", type: "bool", initial: true }]} />
        </div>
      )}
      {edit && <SetupForm entity="items" noun="item" fields={itemFields} currency={menu.currency} products={products} record={edit.record} preset={{ section_id: edit.section }} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); changed(); }} />}
    </div>
  );
}
