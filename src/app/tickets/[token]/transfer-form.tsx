"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send } from "lucide-react";
import { useLocale, useT } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { confirmDialog } from "@/components/ui/confirm-dialog";

/** Hand a ticket to someone else: the new holder gets a fresh code + link by email, this QR stops working. */
export function TransferForm({ token, ticketId, label }: { token: string; ticketId: string; label: string }) {
  const t = useT();
  const locale = useLocale();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const ok = await confirmDialog({ title: t("public.tickets.transfer.confirmTitle"), body: t("public.tickets.transfer.confirmBody", { name: name.trim(), email: email.trim() }), confirmLabel: t("public.tickets.transfer.button"), cancelLabel: t("common.cancel"), tone: "danger" });
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/ticketing/t/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket_id: ticketId, name: name.trim(), email: email.trim() }) });
      const data = (await res.json().catch(() => null)) as { error?: string; detail?: unknown } | null;
      if (!res.ok) throw new LocalizedError(publicErrorText(t, locale, res.status, data, { not_transferable: "public.tickets.transfer.notTransferable", too_many_transfers: "public.tickets.transfer.tooMany" }, "public.tickets.transfer.failed"));
      setMsg({ tone: "success", text: t("public.tickets.transfer.sent", { email: email.trim() }) });
      setOpen(false);
      router.refresh();
    } catch (err) {
      setMsg({ tone: "error", text: localizedMessage(err, t("public.tickets.transfer.failed")) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 w-full text-start">
      {msg && <Banner tone={msg.tone}>{msg.text}</Banner>}
      {open ? (
        <form onSubmit={submit} className="space-y-2" aria-label={t("public.tickets.transfer.formLabel", { ticket: label })}>
          <Field label={t("public.tickets.transfer.name")} required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} /></Field>
          <Field label={t("public.tickets.transfer.email")} required><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={320} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" touch onClick={() => setOpen(false)}>{t("common.cancel")}</Button>
            <Button type="submit" touch disabled={busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />} {t("public.tickets.transfer.button")}</Button>
          </div>
        </form>
      ) : (
        <Button type="button" variant="outline" size="sm" touch className="w-full" onClick={() => setOpen(true)} aria-label={t("public.tickets.transfer.formLabel", { ticket: label })}>{t("public.tickets.transfer.open")}</Button>
      )}
    </div>
  );
}
