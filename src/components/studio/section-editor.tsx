"use client";

import Link from "next/link";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Banner } from "@/components/ui/feedback";
import type { BusinessData } from "@/lib/studio/data-types";
import { ICONS, LIMITS, SECTION_CATALOG, TONES, type DataKey, type Item, type Section, type SiteSpec } from "@/lib/studio/spec";
import { Choice, defaultLink, iconButtonCls, ImageField, LinkEditor } from "./fields";
import { DATA_SOURCES, hasList } from "./spec-edit";

const TONE_LABELS: Record<(typeof TONES)[number], string> = { default: "Plain", surface: "Tinted", primary: "Brand colour", contrast: "Inverted" };

const WITH_IMAGE = ["hero", "about", "text", "cta", "features"];
const WITH_ITEMS = ["about", "services", "features", "steps", "stats", "faq", "gallery", "text"];
const WITH_PRICE = ["services", "stats"];

const titleCase = (s: string) => s.replace(/(^|-)([a-z])/g, (_, gap, c) => `${gap ? " " : ""}${c.toUpperCase()}`);

const ITEM_WORDS: Record<string, { title: string; text: string }> = {
  faq: { title: "Question", text: "Answer" },
  stats: { title: "Figure or label", text: "What it means" },
  gallery: { title: "Caption", text: "Description" },
};

export function SectionEditor({
  spec,
  data,
  section,
  onChange,
}: {
  spec: SiteSpec;
  data: BusinessData;
  section: Section;
  /** `field` groups quick typing into one undo step. */
  onChange: (patch: Partial<Section>, field?: string) => void;
}) {
  const kind = SECTION_CATALOG[section.type];
  const lists = kind.data as readonly DataKey[];
  const live = section.source === "business";
  const listKey = section.data ?? lists.find((k) => hasList(data, k)) ?? lists[0];
  const items = section.items;
  const setItem = (i: number, patch: Partial<Item>, field: string) =>
    onChange({ items: items.map((item, at) => (at === i ? { ...item, ...patch } : item)) }, `item-${i}-${field}`);
  const moveItem = (i: number, by: -1 | 1) => {
    const next = [...items];
    const [moved] = next.splice(i, 1);
    next.splice(i + by, 0, moved);
    onChange({ items: next });
  };
  const words = ITEM_WORDS[section.type] ?? { title: "Title", text: "Description" };

  return (
    <div className="space-y-4">
      <Field label="Layout">
        <Select value={section.variant} onChange={(e) => onChange({ variant: e.target.value })}>
          {Object.entries(kind.variants).map(([id, description]) => (
            <option key={id} value={id}>
              {titleCase(id)}: {description}
            </option>
          ))}
        </Select>
      </Field>

      <Choice label="Background" value={section.tone} options={TONES.map((t) => ({ id: t, label: TONE_LABELS[t] }))} onChange={(tone) => onChange({ tone })} />

      <Field label="Small line above the heading">
        <Input value={section.eyebrow ?? ""} maxLength={60} onChange={(e) => onChange({ eyebrow: e.target.value }, "eyebrow")} />
      </Field>
      <Field label="Heading">
        <Input value={section.heading ?? ""} maxLength={LIMITS.heading} onChange={(e) => onChange({ heading: e.target.value }, "heading")} />
      </Field>
      <Field label="Text">
        <Textarea rows={4} value={section.body ?? ""} maxLength={LIMITS.body} onChange={(e) => onChange({ body: e.target.value }, "body")} />
      </Field>

      {WITH_IMAGE.includes(section.type) && (
        <ImageField label="Image" value={section.image ?? ""} data={data} onChange={(image) => onChange({ image }, "image")} />
      )}

      {section.type === "team" && <Banner tone="warn">Names and job titles of your team will be public on the site.</Banner>}
      {section.type === "contact" && (
        <p className="text-xs text-muted-foreground">Contact details and form fields are under Details.</p>
      )}
      {section.type === "visit" && (
        <p className="text-xs text-muted-foreground">
          Hours come from your <Link href="/calendar" className="underline">calendar</Link>. The address and phone are under Details.
        </p>
      )}

      {lists.length > 0 && section.type !== "visit" && (
        <div className="space-y-2 rounded-md border border-border p-2.5">
          {section.type === "services" && (
            <Choice
              label="What to list"
              value={section.source}
              options={[
                { id: "business", label: "Live from your business" },
                { id: "custom", label: "Typed here" },
              ]}
              onChange={(source) => onChange({ source })}
            />
          )}
          {live && (
            <>
              {lists.length > 1 && (
                <Field label="Which list">
                  <Select value={listKey} onChange={(e) => onChange({ data: e.target.value as DataKey })}>
                    {lists.map((k) => (
                      <option key={k} value={k}>
                        {titleCase(k)}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <p className="text-xs text-muted-foreground">
                {hasList(data, listKey)
                  ? "This list updates from your business when you save or publish. Edit it in "
                  : `There is nothing to show yet, so this section is left off the page. Add ${DATA_SOURCES[listKey].label} in `}
                <Link href={DATA_SOURCES[listKey].href} className="underline">
                  {DATA_SOURCES[listKey].href.slice(1).split("/")[0]}
                </Link>
                .
              </p>
              <Field label="Show at most" hint="Leave empty to show all.">
                <Input
                  type="number"
                  min={1}
                  max={48}
                  value={section.limit ?? ""}
                  onChange={(e) => {
                    const n = Math.floor(Number(e.target.value));
                    onChange({ limit: e.target.value && n >= 1 ? Math.min(48, n) : undefined }, "limit");
                  }}
                />
              </Field>
            </>
          )}
        </div>
      )}

      {WITH_ITEMS.includes(section.type) && !live && (
        <div className="space-y-2">
          <p className="text-xs font-medium">Items</p>
          {items.map((item, i) => (
            <fieldset key={i} className="space-y-2 rounded-md border border-border p-2.5">
              <legend className="px-1 text-xs text-muted-foreground">Item {i + 1}</legend>
              <Field label={words.title} error={item.title.trim() ? null : "Without this the item is left out."}>
                <Input value={item.title} maxLength={120} onChange={(e) => setItem(i, { title: e.target.value }, "title")} />
              </Field>
              <Field label={words.text}>
                <Textarea rows={2} value={item.text ?? ""} maxLength={LIMITS.itemText} onChange={(e) => setItem(i, { text: e.target.value }, "text")} />
              </Field>
              {WITH_PRICE.includes(section.type) && (
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Price">
                    <Input value={item.price ?? ""} maxLength={40} onChange={(e) => setItem(i, { price: e.target.value }, "price")} />
                  </Field>
                  <Field label="Note">
                    <Input value={item.meta ?? ""} maxLength={80} onChange={(e) => setItem(i, { meta: e.target.value }, "meta")} />
                  </Field>
                </div>
              )}
              {section.type === "features" && (
                <Field label="Icon">
                  <Select value={item.icon ?? ""} onChange={(e) => setItem(i, { icon: (e.target.value || undefined) as Item["icon"] }, "icon")}>
                    <option value="">None</option>
                    {ICONS.map((icon) => (
                      <option key={icon} value={icon}>
                        {titleCase(icon)}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              {(section.type === "gallery" || section.type === "services") && (
                <ImageField label="Image" value={item.image ?? ""} data={data} onChange={(image) => setItem(i, { image }, "image")} />
              )}
              <div className="flex justify-end gap-1">
                <button type="button" aria-label={`Move item ${i + 1} up`} className={iconButtonCls} disabled={i === 0} onClick={() => moveItem(i, -1)}>
                  <ArrowUp className="h-4 w-4" aria-hidden />
                </button>
                <button type="button" aria-label={`Move item ${i + 1} down`} className={iconButtonCls} disabled={i === items.length - 1} onClick={() => moveItem(i, 1)}>
                  <ArrowDown className="h-4 w-4" aria-hidden />
                </button>
                <button type="button" aria-label={`Remove item ${i + 1}`} className={iconButtonCls} onClick={() => onChange({ items: items.filter((_, at) => at !== i) })}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </fieldset>
          ))}
          <Button
            type="button"
            size="sm"
            variant="outline"
            touch
            disabled={items.length >= LIMITS.items}
            onClick={() => onChange({ items: [...items, { title: `New ${words.title.toLowerCase()}` }] })}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden /> Add item
          </Button>
        </div>
      )}

      <div className="space-y-2">
        {section.actions.map((action, i) => (
          <LinkEditor
            key={i}
            legend={`Button ${i + 1}`}
            link={action}
            spec={spec}
            data={data}
            onChange={(l) => onChange({ actions: section.actions.map((a, at) => (at === i ? l : a)) }, `action-${i}`)}
            onRemove={() => onChange({ actions: section.actions.filter((_, at) => at !== i) })}
          />
        ))}
        {section.actions.length < 2 && (
          <Button type="button" size="sm" variant="outline" touch onClick={() => onChange({ actions: [...section.actions, defaultLink(spec)] })}>
            <Plus className="h-3.5 w-3.5" aria-hidden /> Add a button
          </Button>
        )}
      </div>

      <Checkbox label="Hide this section" checked={section.hidden} onChange={(e) => onChange({ hidden: e.target.checked })} />
    </div>
  );
}
