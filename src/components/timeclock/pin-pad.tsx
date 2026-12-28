"use client";

import { Delete, Loader2 } from "lucide-react";
import { useT } from "@/components/i18n/provider";

/** On-screen number pad plus an ordinary password field, so a keyboard works too. */
export function PinPad({ pin, setPin, busy, onSubmit }: { pin: string; setPin: (v: string) => void; busy: boolean; onSubmit: () => void }) {
  const t = useT();
  const add = (d: string) => setPin((pin + d).slice(0, 6));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (pin.length >= 4 && !busy) onSubmit();
      }}
      className="mx-auto w-full max-w-xs space-y-3"
    >
      <label className="block">
        <span className="mb-1 block text-sm font-medium">{t("public.clock.enterPin")}</span>
        <input
          type="password"
          dir="ltr"
          inputMode="numeric"
          autoComplete="off"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
          className="h-14 w-full rounded-xl border border-border bg-background text-center text-2xl tracking-[0.5em] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
      <div dir="ltr" className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} type="button" onClick={() => add(d)} className="h-14 rounded-xl border border-border bg-card text-xl font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {d}
          </button>
        ))}
        <span aria-hidden />
        <button type="button" onClick={() => add("0")} className="h-14 rounded-xl border border-border bg-card text-xl font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          0
        </button>
        <button type="button" aria-label={t("public.clock.deleteDigit")} onClick={() => setPin(pin.slice(0, -1))} className="flex h-14 items-center justify-center rounded-xl border border-border bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Delete className="h-5 w-5" aria-hidden />
        </button>
      </div>
      <button type="submit" disabled={pin.length < 4 || busy} className="flex h-14 w-full items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
        {busy && <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.clock.continue")}
      </button>
    </form>
  );
}
