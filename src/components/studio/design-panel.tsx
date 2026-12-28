"use client";

import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { ART_DIRECTIONS } from "@/lib/studio/art-direction";
import type { BusinessData } from "@/lib/studio/data-types";
import { ART_DIRECTION_IDS, type SiteSpec } from "@/lib/studio/spec";
import { derivePalette, FONT_PAIRING_IDS, FONT_PAIRINGS, ORNAMENTS, SHAPES, SPACINGS, type FontPairingId, type Ornament } from "@/lib/studio/theme";
import { Choice } from "./fields";
import { applyDirection, recolour } from "./spec-edit";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const COLOURS = [
  { key: "primary", label: "Main colour" },
  { key: "accent", label: "Second colour" },
  { key: "background", label: "Background" },
] as const;

export function DesignPanel({ spec, data, onChange }: { spec: SiteSpec; data: BusinessData; onChange: (next: SiteSpec, field?: string) => void }) {
  const brand = spec.brand;
  const set = (patch: Partial<SiteSpec["brand"]>) => onChange({ ...spec, brand: { ...brand, ...patch } });

  return (
    <div className="space-y-5">
      <fieldset>
        <legend className="mb-1 text-xs font-medium">Style</legend>
        <p className="mb-2 text-xs text-muted-foreground">Changes colours, type and layouts. Your words and images stay.</p>
        <div className="grid grid-cols-2 gap-2">
          {ART_DIRECTION_IDS.map((id) => {
            const direction = ART_DIRECTIONS[id];
            const palette = derivePalette({
              primary: data.brand.primary ?? direction.seed.primary,
              accent: data.brand.primary ? data.brand.accent : direction.seed.accent,
              background: data.brand.primary ? null : direction.seed.background,
              mode: direction.mode,
            });
            const active = brand.artDirection === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                title={direction.feel}
                onClick={() => onChange(applyDirection(spec, data, id))}
                className={`rounded-lg border p-2 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? "border-primary ring-1 ring-primary" : "border-border hover:border-primary/50"}`}
              >
                <span aria-hidden className="mb-1.5 flex h-8 items-center gap-1 rounded px-2" style={{ background: palette.background }}>
                  <span className="h-4 w-4 rounded-full" style={{ background: palette.primary }} />
                  <span className="h-4 w-4 rounded-full" style={{ background: palette.accent }} />
                  <span className="ms-auto text-sm font-semibold" style={{ color: palette.text }}>
                    Aa
                  </span>
                </span>
                <span className="block text-xs font-medium leading-tight">{direction.label}</span>
              </button>
            );
          })}
        </div>
      </fieldset>

      <Choice
        label="Light or dark"
        value={brand.mode}
        options={[
          { id: "light", label: "Light" },
          { id: "dark", label: "Dark" },
        ]}
        onChange={(mode) => onChange(recolour(spec, { mode }))}
      />

      <div className="grid grid-cols-3 gap-2">
        {COLOURS.map(({ key, label }) => (
          <label key={key} className="block text-xs font-medium">
            {label}
            <input
              type="color"
              value={brand.palette[key]}
              onChange={(e) => onChange(recolour(spec, { [key]: e.target.value.toLowerCase() }), `colour-${key}`)}
              className="mt-1 block h-11 w-full cursor-pointer rounded-md border border-border bg-transparent p-1 sm:h-9"
            />
          </label>
        ))}
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">Colours are adjusted where needed so text stays readable.</p>

      <Field label="Fonts">
        <Select value={brand.fonts} onChange={(e) => set({ fonts: e.target.value as FontPairingId })}>
          {FONT_PAIRING_IDS.map((id) => (
            <option key={id} value={id}>
              {FONT_PAIRINGS[id].display} and {FONT_PAIRINGS[id].body}
            </option>
          ))}
        </Select>
      </Field>

      <Choice label="Corners" value={brand.shape} options={SHAPES.map((s) => ({ id: s, label: cap(s) }))} onChange={(shape) => set({ shape })} />
      <Choice label="Spacing" value={brand.spacing} options={SPACINGS.map((s) => ({ id: s, label: cap(s) }))} onChange={(spacing) => set({ spacing })} />

      <Field label="Decoration">
        <Select value={brand.ornament} onChange={(e) => set({ ornament: e.target.value as Ornament })}>
          {ORNAMENTS.map((o) => (
            <option key={o} value={o}>
              {cap(o)}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}
