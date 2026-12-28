"use client";

import { useEffect, useState } from "react";
import { Copy, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Loading } from "@/components/ui/feedback";
import { api } from "@/components/finance/shared";
import type { ReputationSettings } from "@/lib/reputation/settings";
import { errText, type Notice } from "./shared";

/** The public review page and the code to put it on another website. */
export function WallTab({ slug, onNotice }: { slug: string; onNotice: (n: Notice) => void }) {
  const [settings, setSettings] = useState<ReputationSettings | null>(null);
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    setOrigin(window.location.origin);
    api<{ settings: ReputationSettings }>("/api/reputation/settings").then((r) => setSettings(r.settings)).catch((e: unknown) => onNotice({ tone: "error", text: errText(e, "Could not load settings.") }));
  }, [onNotice]);
  if (!settings) return <Loading label="Loading…" className="rounded-xl border border-border bg-card" />;
  const code = `<iframe src="${origin}/p/reviews/${slug}" title="Reviews" loading="lazy" style="width:100%;height:640px;border:0"></iframe>`;
  async function toggle(on: boolean) {
    try {
      const r = await api<{ settings: ReputationSettings }>("/api/reputation/settings", { method: "PUT", body: JSON.stringify({ wall_enabled: on }) });
      setSettings(r.settings);
      onNotice({ tone: "success", text: on ? "The review wall is on." : "The review wall is off." });
    } catch (e) {
      onNotice({ tone: "error", text: errText(e, "Could not save.") });
    }
  }
  return (
    <section className="space-y-4 rounded-xl border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground">Choose reviews in the inbox with Show on wall. The average always counts every review, not only the ones you picked.</p>
      <Checkbox label="Show collected reviews on the public page" checked={settings.wall_enabled} onChange={(e) => void toggle(e.target.checked)} />
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" touch><a href={`/reviews/${slug}`} target="_blank" rel="noopener"><ExternalLink className="h-4 w-4" aria-hidden /> Open the review page</a></Button>
      </div>
      <Field label="Embed code" hint="Paste this into your website."><Textarea readOnly rows={3} value={code} dir="ltr" className="font-mono text-xs" /></Field>
      <Button variant="outline" touch onClick={() => void navigator.clipboard.writeText(code).then(() => onNotice({ tone: "success", text: "Code copied." })).catch(() => onNotice({ tone: "error", text: "Copy the code by hand." }))}><Copy className="h-4 w-4" aria-hidden /> Copy code</Button>
    </section>
  );
}
