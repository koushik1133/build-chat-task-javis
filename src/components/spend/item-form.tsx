"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useT } from "@/components/i18n/provider";
import type { MessageKey } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Banner } from "@/components/ui/feedback";
import { Tabs } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { ItemInput, ItemKind, ReceiptSuggestion, VehicleType } from "@/lib/spend/types";
import { minorToInput, parseMoneyInput, todayYmd } from "./shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

export interface ItemFormConfig {
  currency: string;
  categories: Array<{ key: string; label: string }>;
  vehicles: string[];
  mileageUnit: string;
  /** Project picker for billable lines (app only). */
  projects?: Array<{ id: string; name: string }> | null;
}

const KINDS: readonly ItemKind[] = ["expense", "mileage", "per_diem"];
const VEHICLE: Partial<Record<string, MessageKey>> = {
  car: "public.expenses.form.vehicle.car",
  motorcycle: "public.expenses.form.vehicle.motorcycle",
  bicycle: "public.expenses.form.vehicle.bicycle",
  van: "public.expenses.form.vehicle.van",
  electric_car: "public.expenses.form.vehicle.electric_car",
};

/**
 * One claim line. Receipt suggestions (OCR-lite) only pre-fill the fields —
 * the person checks and saves them; nothing is stored until they do.
 */
export function ItemForm({
  config,
  suggestion,
  receiptAttachmentId,
  onSubmit,
  onCancel,
  submitLabel,
  idPrefix = "item",
}: {
  config: ItemFormConfig;
  suggestion?: ReceiptSuggestion | null;
  receiptAttachmentId?: string | null;
  onSubmit: (item: ItemInput) => Promise<void>;
  onCancel?: () => void;
  submitLabel?: string;
  idPrefix?: string;
}) {
  const workspaceCurrency = useWorkspaceCurrency();
  const t = useT();
  const [kind, setKind] = useState<ItemKind>("expense");
  const [spentOn, setSpentOn] = useState(suggestion?.date ?? todayYmd());
  const [merchant, setMerchant] = useState(suggestion?.merchant ?? "");
  const [category, setCategory] = useState(config.categories[0]?.key ?? "other");
  const [amount, setAmount] = useState(minorToInput(suggestion?.total_minor, suggestion?.currency ?? workspaceCurrency));
  const [tax, setTax] = useState(minorToInput(suggestion?.tax_minor, suggestion?.currency ?? workspaceCurrency));
  const [currency, setCurrency] = useState(suggestion?.currency ?? config.currency);
  const [fxRate, setFxRate] = useState("");
  const [notes, setNotes] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [distance, setDistance] = useState("");
  const [vehicle, setVehicle] = useState(config.vehicles[0] ?? "car");
  const [roundTrip, setRoundTrip] = useState(false);
  const [destination, setDestination] = useState("");
  const [days, setDays] = useState("1");
  const [travelDays, setTravelDays] = useState(false);
  const [billable, setBillable] = useState(false);
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (suggestion) {
      if (suggestion.date) setSpentOn(suggestion.date);
      if (suggestion.merchant) setMerchant(suggestion.merchant);
      if (suggestion.total_minor !== null) setAmount(minorToInput(suggestion.total_minor, suggestion.currency ?? workspaceCurrency));
      if (suggestion.tax_minor !== null) setTax(minorToInput(suggestion.tax_minor, suggestion.currency ?? workspaceCurrency));
      if (suggestion.currency) setCurrency(suggestion.currency);
    }
  }, [suggestion]);

  const foreign = currency.trim().toUpperCase() !== config.currency.toUpperCase();
  const id = (k: string) => `${idPrefix}-${k}`;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const base = { spent_on: spentOn, notes: notes.trim() || null, billable: billable && Boolean(projectId), project_id: billable && projectId ? projectId : null, receipt_attachment_id: receiptAttachmentId ?? null };
    let item: ItemInput;
    if (kind === "expense") {
      const amt = parseMoneyInput(amount, currency.trim().toUpperCase());
      const tx = tax.trim() ? parseMoneyInput(tax, currency.trim().toUpperCase()) : 0;
      if (!merchant.trim()) return setError(t("public.expenses.form.err.merchant"));
      if (!amt) return setError(t("public.expenses.form.err.amount"));
      if (tx === null) return setError(t("public.expenses.form.err.tax"));
      item = { kind: "expense", ...base, merchant: merchant.trim(), category, amount_minor: amt, tax_minor: tx, currency: currency.trim().toUpperCase(), ...(foreign && fxRate.trim() ? { fx_rate: fxRate.trim() } : {}) };
    } else if (kind === "mileage") {
      const d = Number(distance);
      if (!from.trim() || !to.trim()) return setError(t("public.expenses.form.err.trip"));
      if (!(d > 0)) return setError(t("public.expenses.form.err.distance"));
      item = { kind: "mileage", ...base, receipt_attachment_id: null, mileage_from: from.trim(), mileage_to: to.trim(), distance: d, vehicle: vehicle as VehicleType, round_trip: roundTrip };
    } else {
      const n = Number(days);
      if (!destination.trim()) return setError(t("public.expenses.form.err.destination"));
      if (!(n > 0)) return setError(t("public.expenses.form.err.days"));
      item = { kind: "per_diem", ...base, receipt_attachment_id: null, destination: destination.trim(), days: n, travel_days: travelDays };
    }
    setBusy(true);
    try {
      await onSubmit(item);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("public.expenses.form.err.save"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3" noValidate>
      {!receiptAttachmentId && <Tabs id={id("kind")} label={t("public.expenses.form.kind")} value={kind} onChange={setKind} tabs={KINDS.map((k) => ({ id: k, label: t(`public.expenses.form.kind.${k}`) }))} className="w-fit" />}
      {suggestion && suggestion.source !== "manual" && (
        <Banner tone="info">{t("public.expenses.form.readFromReceipt")}</Banner>
      )}
      {suggestion && suggestion.source === "manual" && receiptAttachmentId && <Banner tone="info">{t("public.expenses.form.enterFromReceipt")}</Banner>}
      {error && <Banner tone="error">{error}</Banner>}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("public.expenses.form.date")} required>
          <Input id={id("date")} type="date" required value={spentOn} max={todayYmd()} onChange={(e) => setSpentOn(e.target.value)} />
        </Field>
        {kind === "expense" && (
          <Field label={t("public.expenses.form.category")} required>
            <Select id={id("category")} value={category} onChange={(e) => setCategory(e.target.value)}>
              {config.categories.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>

      {kind === "expense" && (
        <>
          <Field label={t("public.expenses.form.merchant")} required>
            <Input id={id("merchant")} value={merchant} maxLength={200} onChange={(e) => setMerchant(e.target.value)} autoComplete="off" />
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label={t("public.expenses.form.amount")} required>
              <Input id={id("amount")} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            </Field>
            <Field label={t("public.expenses.form.tax")}>
              <Input id={id("tax")} inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} placeholder="0.00" />
            </Field>
            <Field label={t("public.expenses.form.currency")}>
              <Input id={id("currency")} value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} autoCapitalize="characters" />
            </Field>
          </div>
          {foreign && (
            <Field label={t("public.expenses.form.rate", { from: currency || "?", to: config.currency })} hint={t("public.expenses.form.rateHint")}>
              <Input id={id("fx")} inputMode="decimal" value={fxRate} onChange={(e) => setFxRate(e.target.value)} placeholder={t("public.expenses.form.ratePlaceholder")} />
            </Field>
          )}
        </>
      )}

      {kind === "mileage" && (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("public.expenses.form.from")} required>
              <Input id={id("from")} value={from} maxLength={200} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label={t("public.expenses.form.to")} required>
              <Input id={id("to")} value={to} maxLength={200} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("public.expenses.form.distance", { unit: config.mileageUnit })} required>
              <Input id={id("distance")} inputMode="decimal" value={distance} onChange={(e) => setDistance(e.target.value)} />
            </Field>
            <Field label={t("public.expenses.form.vehicle")}>
              <Select id={id("vehicle")} value={vehicle} onChange={(e) => setVehicle(e.target.value)}>
                {config.vehicles.map((v) => (
                  <option key={v} value={v}>
                    {VEHICLE[v] ? t(VEHICLE[v] as MessageKey) : v.replace("_", " ")}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Checkbox label={t("public.expenses.form.roundTrip")} checked={roundTrip} onChange={(e) => setRoundTrip(e.target.checked)} />
        </>
      )}

      {kind === "per_diem" && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("public.expenses.form.destination")} required>
              <Input id={id("destination")} value={destination} maxLength={80} onChange={(e) => setDestination(e.target.value)} />
            </Field>
            <Field label={t("public.expenses.form.days")} required>
              <Input id={id("days")} inputMode="decimal" value={days} onChange={(e) => setDays(e.target.value)} />
            </Field>
          </div>
          <Checkbox label={t("public.expenses.form.travelDays")} checked={travelDays} onChange={(e) => setTravelDays(e.target.checked)} />
        </>
      )}

      {config.projects && config.projects.length > 0 && (
        <div className={cn("rounded-lg border border-border p-3", billable && "bg-secondary/30")}>
          <Checkbox label={t("public.expenses.form.billable")} checked={billable} onChange={(e) => setBillable(e.target.checked)} />
          {billable && (
            <Field label={t("public.expenses.form.project")} className="mt-2">
              <Select id={id("project")} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">{t("public.expenses.form.chooseProject")}</option>
                {config.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>
      )}

      <Field label={t("public.expenses.form.notes")}>
        <Textarea id={id("notes")} rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onCancel && (
          <Button type="button" variant="outline" touch onClick={onCancel}>
            {t("common.cancel")}
          </Button>
        )}
        <Button type="submit" touch disabled={busy}>
          {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
          {submitLabel ?? t("public.expenses.form.add")}
        </Button>
      </div>
    </form>
  );
}
