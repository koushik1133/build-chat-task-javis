"use client";

import { useState } from "react";
import { Images, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import type { BusinessData } from "@/lib/studio/data-types";
import { FEATURE_IDS, LIMITS, type FeatureId, type Link as SiteLink, type SiteSpec } from "@/lib/studio/spec";
import { safeImageSrc, safeUrl } from "@/lib/studio/safety";
import { imageProblem, ownImages } from "./spec-edit";

export const iconButtonCls =
  "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30 sm:h-8 sm:w-8";

/** A small set of choices shown as buttons. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ id: T; label: string; hint?: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-xs font-medium">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={value === o.id}
            title={o.hint}
            onClick={() => onChange(o.id)}
            className={`min-h-11 rounded-md border px-3 py-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8 ${
              value === o.id ? "border-primary bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:bg-secondary/60"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function ImageField({ label, value, onChange, data }: { label: string; value: string; onChange: (v: string) => void; data: BusinessData }) {
  const [open, setOpen] = useState(false);
  const mine = ownImages(data);
  return (
    <div>
      <Field label={label} hint="Paste an https:// image address." error={imageProblem(value)}>
        <Input value={value} inputMode="url" placeholder="https://" onChange={(e) => onChange(e.target.value)} />
      </Field>
      <div className="mt-1 flex flex-wrap gap-2">
        {mine.length > 0 && (
          <Button type="button" size="sm" variant="outline" touch aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <Images className="h-3.5 w-3.5" aria-hidden /> Use one of your pictures
          </Button>
        )}
        {value && (
          <Button type="button" size="sm" variant="ghost" touch onClick={() => onChange("")}>
            Remove image
          </Button>
        )}
      </div>
      {open && (
        <ul className="mt-2 grid max-h-48 grid-cols-4 gap-2 overflow-y-auto rounded-md border border-border p-2">
          {mine.map((img) => (
            <li key={img.src}>
              <button
                type="button"
                aria-label={`Use the picture of ${img.label}`}
                aria-pressed={value === img.src}
                onClick={() => {
                  onChange(img.src);
                  setOpen(false);
                }}
                className="block aspect-square w-full overflow-hidden rounded border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:ring-2 aria-pressed:ring-primary"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={safeImageSrc(img.src) ?? ""} alt="" loading="lazy" className="h-full w-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const FEATURE_LABELS: Record<FeatureId, string> = {
  booking: "Booking page", classes: "Class timetable", shop: "Online shop", join: "Membership sign-up", give: "Donation page",
  events: "Events page", courses: "Courses page", dine: "Table reservations", stay: "Stays page", homes: "Homes to rent",
  careers: "Jobs page", help: "Help centre", form: "Your form", reviews: "Reviews page",
};

function linkTarget(link: SiteLink): string {
  if (link.kind === "feature") return `feature:${link.feature}`;
  if (link.kind === "section") return `section:${link.section}`;
  if (link.kind === "page") return `page:${link.page}`;
  return link.kind;
}

function toLink(target: string, label: string, previous?: SiteLink): SiteLink {
  const [kind, id] = target.split(":");
  if (kind === "feature") return { kind: "feature", feature: id as FeatureId, label };
  if (kind === "section") return { kind: "section", section: id, label };
  if (kind === "page") return { kind: "page", page: id, label };
  if (kind === "phone") return { kind: "phone", label };
  if (kind === "email") return { kind: "email", label };
  return { kind: "url", url: previous?.kind === "url" ? previous.url : "https://", label };
}

/** A button on the site: what it says and where it goes. */
export function LinkEditor({
  legend,
  link,
  spec,
  data,
  onChange,
  onRemove,
}: {
  legend: string;
  link: SiteLink;
  spec: SiteSpec;
  data: BusinessData;
  onChange: (l: SiteLink) => void;
  onRemove: () => void;
}) {
  const features = FEATURE_IDS.filter((f) => data.links[f] || (link.kind === "feature" && link.feature === f));
  const sections = spec.pages.flatMap((p) => p.sections);
  const target = linkTarget(link);
  return (
    <fieldset className="space-y-2 rounded-md border border-border p-2.5">
      <legend className="px-1 text-xs font-medium">{legend}</legend>
      <div className="flex items-end gap-1">
        <Field label="Button label" className="flex-1" error={link.label.trim() ? null : "Give the button a label."}>
          <Input value={link.label} maxLength={LIMITS.label} onChange={(e) => onChange({ ...link, label: e.target.value })} />
        </Field>
        <button type="button" aria-label={`Remove ${legend.toLowerCase()}`} className={iconButtonCls} onClick={onRemove}>
          <Trash2 className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <Field label="Goes to">
        <Select value={target} onChange={(e) => onChange(toLink(e.target.value, link.label, link))}>
          {features.length > 0 && (
            <optgroup label="Your public pages">
              {features.map((f) => (
                <option key={f} value={`feature:${f}`}>
                  {FEATURE_LABELS[f]}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="A section of this site">
            {sections.map((s) => (
              <option key={s.id} value={`section:${s.id}`}>
                {s.heading || s.type}
              </option>
            ))}
          </optgroup>
          {spec.pages.length > 1 && (
            <optgroup label="A page of this site">
              {spec.pages.map((p) => (
                <option key={p.id} value={`page:${p.id}`}>
                  {p.title}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Other">
            {(spec.contact.phone || link.kind === "phone") && <option value="phone">Call your phone number</option>}
            {(spec.contact.email || link.kind === "email") && <option value="email">Email you</option>}
            <option value="url">Another web address</option>
          </optgroup>
        </Select>
      </Field>
      {link.kind === "url" && (
        <Field label="Web address" error={safeUrl(link.url) ? null : "Use a full address, such as https://example.com"}>
          <Input value={link.url} inputMode="url" onChange={(e) => onChange({ ...link, url: e.target.value })} />
        </Field>
      )}
    </fieldset>
  );
}

export function defaultLink(spec: SiteSpec): SiteLink {
  const contact = spec.pages.flatMap((p) => p.sections).find((s) => s.type === "contact");
  const first = contact ?? spec.pages[0].sections[0];
  return { kind: "section", section: first.id, label: "Contact us" };
}
