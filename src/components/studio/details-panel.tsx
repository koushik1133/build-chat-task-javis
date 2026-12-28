"use client";

import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import type { BusinessData } from "@/lib/studio/data-types";
import { FORM_FIELDS, PHONE_RE, SOCIAL_NETWORKS, type Contact, type FormSpec, type SiteSpec } from "@/lib/studio/spec";
import { safeUrl } from "@/lib/studio/safety";
import { defaultLink, iconButtonCls, ImageField, LinkEditor } from "./fields";

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const FIELD_NAMES: Record<(typeof FORM_FIELDS)[number], string> = { name: "Name", email: "Email", phone: "Phone", message: "Message" };
const cap = (s: string) => (s === "x" ? "X" : s.charAt(0).toUpperCase() + s.slice(1));

export function DetailsPanel({ spec, data, onChange }: { spec: SiteSpec; data: BusinessData; onChange: (next: SiteSpec, field?: string) => void }) {
  const { meta, contact, form } = spec;
  const setMeta = (patch: Partial<SiteSpec["meta"]>, field: string) => onChange({ ...spec, meta: { ...meta, ...patch } }, `meta-${field}`);
  const setContact = (patch: Partial<Contact>, field: string) => onChange({ ...spec, contact: { ...contact, ...patch } }, `contact-${field}`);
  const setForm = (patch: Partial<FormSpec>, field: string) => onChange({ ...spec, form: { ...form, ...patch } }, `form-${field}`);

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Business</h2>
        <Field label="Name" error={meta.name.trim() ? null : "The site needs a name."}>
          <Input value={meta.name} maxLength={80} onChange={(e) => setMeta({ name: e.target.value }, "name")} />
        </Field>
        <Field label="Tagline">
          <Input value={meta.tagline ?? ""} maxLength={160} onChange={(e) => setMeta({ tagline: e.target.value }, "tagline")} />
        </Field>
        <Field label="Description for search engines">
          <Textarea rows={3} value={meta.description ?? ""} maxLength={300} onChange={(e) => setMeta({ description: e.target.value }, "description")} />
        </Field>
        <ImageField label="Logo" value={meta.logo ?? ""} data={data} onChange={(logo) => setMeta({ logo }, "logo")} />
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Contact details</h2>
        <p className="text-xs text-muted-foreground">Everything here is shown to visitors.</p>
        <Field label="Phone" error={contact.phone && !PHONE_RE.test(contact.phone.trim()) ? "Use digits, spaces and an optional + at the start." : null}>
          <Input value={contact.phone ?? ""} inputMode="tel" maxLength={30} onChange={(e) => setContact({ phone: e.target.value }, "phone")} />
        </Field>
        <Field label="Email" error={contact.email && !EMAIL_RE.test(contact.email.trim()) ? "That does not look like an email address." : null}>
          <Input value={contact.email ?? ""} inputMode="email" maxLength={200} onChange={(e) => setContact({ email: e.target.value }, "email")} />
        </Field>
        <Field label="Address">
          <Textarea rows={2} value={contact.address ?? ""} maxLength={300} onChange={(e) => setContact({ address: e.target.value }, "address")} />
        </Field>
        <Field label="Map link" error={contact.mapUrl && !safeUrl(contact.mapUrl) ? "Use a full https:// address." : null}>
          <Input value={contact.mapUrl ?? ""} inputMode="url" placeholder="https://" onChange={(e) => setContact({ mapUrl: e.target.value }, "map")} />
        </Field>
        {contact.social.map((s, i) => (
          <div key={i} className="flex items-end gap-1">
            <Field label="Network" className="w-32">
              <Select value={s.network} onChange={(e) => setContact({ social: contact.social.map((x, at) => (at === i ? { ...x, network: e.target.value as (typeof SOCIAL_NETWORKS)[number] } : x)) }, "network")}>
                {SOCIAL_NETWORKS.map((n) => (
                  <option key={n} value={n}>
                    {cap(n)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Address" className="flex-1" error={s.url && !safeUrl(s.url) ? "Use a full https:// address." : null}>
              <Input value={s.url} inputMode="url" placeholder="https://" onChange={(e) => setContact({ social: contact.social.map((x, at) => (at === i ? { ...x, url: e.target.value } : x)) }, `social-${i}`)} />
            </Field>
            <button type="button" className={iconButtonCls} aria-label={`Remove ${cap(s.network)} link`} onClick={() => setContact({ social: contact.social.filter((_, at) => at !== i) }, "social")}>
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          </div>
        ))}
        {contact.social.length < 8 && (
          <Button type="button" size="sm" variant="outline" touch onClick={() => setContact({ social: [...contact.social, { network: "instagram", url: "" }] }, "social-add")}>
            <Plus className="h-3.5 w-3.5" aria-hidden /> Add a social link
          </Button>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Contact form</h2>
        <Checkbox label="Show a contact form. Messages arrive in Leads." checked={form.enabled} onChange={(e) => setForm({ enabled: e.target.checked }, "enabled")} />
        {form.enabled && (
          <>
            <fieldset>
              <legend className="mb-1 text-xs font-medium">Fields</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {FORM_FIELDS.map((f) => {
                  const on = form.fields.includes(f);
                  // A form always needs a name and at least one way to reply.
                  const locked = f === "name" || (on && (f === "email" || f === "phone") && !form.fields.includes(f === "email" ? "phone" : "email"));
                  return (
                    <Checkbox
                      key={f}
                      label={FIELD_NAMES[f]}
                      checked={on}
                      disabled={locked}
                      onChange={(e) => setForm({ fields: FORM_FIELDS.filter((x) => (x === f ? e.target.checked : form.fields.includes(x))) }, "fields")}
                    />
                  );
                })}
              </div>
            </fieldset>
            <Field label="Send button label" error={form.submitLabel.trim() ? null : "The button needs a label."}>
              <Input value={form.submitLabel} maxLength={40} onChange={(e) => setForm({ submitLabel: e.target.value }, "submit")} />
            </Field>
            <Field label="Thank-you message" error={form.successMessage.trim() ? null : "Write a short thank-you."}>
              <Textarea rows={2} value={form.successMessage} maxLength={200} onChange={(e) => setForm({ successMessage: e.target.value }, "success")} />
            </Field>
          </>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Header and footer</h2>
        {spec.nav.cta ? (
          <LinkEditor
            legend="Header button"
            link={spec.nav.cta}
            spec={spec}
            data={data}
            onChange={(cta) => onChange({ ...spec, nav: { cta } }, "nav-cta")}
            onRemove={() => onChange({ ...spec, nav: {} })}
          />
        ) : (
          <Button type="button" size="sm" variant="outline" touch onClick={() => onChange({ ...spec, nav: { cta: defaultLink(spec) } })}>
            <Plus className="h-3.5 w-3.5" aria-hidden /> Add a header button
          </Button>
        )}
        <Field label="Footer note">
          <Textarea rows={2} value={spec.footer.note ?? ""} maxLength={300} onChange={(e) => onChange({ ...spec, footer: { note: e.target.value } }, "footer")} />
        </Field>
      </section>
    </div>
  );
}
