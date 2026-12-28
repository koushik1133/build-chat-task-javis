"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowLeft, ArrowUp, Eye, EyeOff, GripVertical, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import type { BusinessData } from "@/lib/studio/data-types";
import { LIMITS, SECTION_CATALOG, type Section, type SectionType, type SiteSpec } from "@/lib/studio/spec";
import { iconButtonCls } from "./fields";
import { SectionEditor } from "./section-editor";
import { addOptions, addSection, findSection, moveSection, removeSection, reorderSection, updateSection, type Problem } from "./spec-edit";

export function sectionName(s: Section): string {
  return SECTION_CATALOG[s.type].label;
}

export function SectionPanel({
  spec,
  data,
  pageId,
  selected,
  problems,
  onPage,
  onSelect,
  onChange,
}: {
  spec: SiteSpec;
  data: BusinessData;
  pageId: string;
  selected: string | null;
  problems: Problem[];
  onPage: (id: string) => void;
  onSelect: (id: string | null) => void;
  onChange: (next: SiteSpec, field?: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const page = spec.pages.find((p) => p.id === pageId) ?? spec.pages[0];
  const hit = selected ? findSection(spec, selected) : null;

  async function remove(s: Section) {
    if (!(await confirmDialog({ title: `Remove the ${sectionName(s)} section?`, body: "Undo brings it back until you leave this page.", confirmLabel: "Remove", tone: "danger" }))) return;
    if (selected === s.id) onSelect(null);
    onChange(removeSection(spec, s.id));
  }

  if (hit) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <button type="button" className={iconButtonCls} aria-label="Back to all sections" onClick={() => onSelect(null)}>
            <ArrowLeft className="h-4 w-4" aria-hidden />
          </button>
          <h2 className="text-sm font-semibold">{sectionName(hit.section)}</h2>
        </div>
        <SectionEditor
          key={hit.section.id}
          spec={spec}
          data={data}
          section={hit.section}
          onChange={(patch, field) => onChange(updateSection(spec, hit.section.id, patch), field ? `${hit.section.id}-${field}` : undefined)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {spec.pages.length > 1 && (
        <Field label="Page">
          <Select value={page.id} onChange={(e) => onPage(e.target.value)}>
            {spec.pages.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <ul className="space-y-1.5" aria-label="Sections, top to bottom">
        {page.sections.map((s, i) => {
          const name = sectionName(s);
          const bad = problems.some((p) => p.where === s.id);
          return (
            <li
              key={s.id}
              draggable
              onDragStart={(e) => {
                setDragFrom(i);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", s.id);
              }}
              onDragOver={(e) => {
                if (dragFrom !== null) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragFrom !== null) onChange(reorderSection(spec, page.id, dragFrom, i));
                setDragFrom(null);
              }}
              onDragEnd={() => setDragFrom(null)}
              className={cn("rounded-lg border bg-background", bad ? "border-destructive/60" : "border-border", dragFrom === i && "opacity-50")}
            >
              <button
                type="button"
                onClick={() => onSelect(s.id)}
                className="flex min-h-11 w-full items-center gap-2 rounded-t-lg px-2.5 py-2 text-start hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-muted-foreground" aria-hidden />
                <span className={cn("min-w-0 flex-1", s.hidden && "opacity-50")}>
                  <span className="block truncate text-sm font-medium">{name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{s.hidden ? "Hidden" : s.heading || "No heading"}</span>
                </span>
                <Pencil className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="sr-only">Edit</span>
              </button>
              <div className="flex justify-end gap-0.5 border-t border-border px-1">
                <button type="button" className={iconButtonCls} aria-label={`Move ${name} up`} disabled={i === 0} onClick={() => onChange(moveSection(spec, s.id, -1))}>
                  <ArrowUp className="h-4 w-4" aria-hidden />
                </button>
                <button type="button" className={iconButtonCls} aria-label={`Move ${name} down`} disabled={i === page.sections.length - 1} onClick={() => onChange(moveSection(spec, s.id, 1))}>
                  <ArrowDown className="h-4 w-4" aria-hidden />
                </button>
                <button type="button" className={iconButtonCls} aria-label={s.hidden ? `Show ${name}` : `Hide ${name}`} aria-pressed={s.hidden} onClick={() => onChange(updateSection(spec, s.id, { hidden: !s.hidden }))}>
                  {s.hidden ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
                </button>
                <button type="button" className={iconButtonCls} aria-label={`Remove ${name}`} disabled={page.sections.length <= 1} onClick={() => void remove(s)}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <Button type="button" variant="outline" size="sm" touch className="w-full" aria-expanded={adding} disabled={page.sections.length >= LIMITS.sections} onClick={() => setAdding((v) => !v)}>
        <Plus className="h-3.5 w-3.5" aria-hidden /> Add a section
      </Button>
      {adding && (
        <ul className="grid grid-cols-2 gap-1.5">
          {addOptions(data).map((option) => (
            <li key={option.type}>
              {option.available ? (
                <button
                  type="button"
                  onClick={() => {
                    const added = addSection(spec, data, page.id, option.type as SectionType);
                    if (!added) return;
                    onChange(added.spec);
                    onSelect(added.id);
                    setAdding(false);
                  }}
                  className="flex min-h-11 w-full items-center rounded-md border border-border px-2.5 py-2 text-start text-xs font-medium hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {option.label}
                </button>
              ) : (
                <Link href={option.needs!.href} className="flex min-h-11 w-full flex-col justify-center rounded-md border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-secondary/40">
                  <span className="font-medium">{option.label}</span>
                  <span className="text-[11px]">Add {option.needs!.label} first</span>
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
