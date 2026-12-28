"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { todayLocalISODate } from "@/components/finance/shared";

export interface BookChoice {
  startsAt: string;
  bookingTypeId: string | null;
}

interface BookingTypeOption {
  id: string;
  name: string;
  active?: boolean;
}

/**
 * Pick a day, a time and (optionally) what kind of booking, for a customer or an enquiry.
 * The caller makes the request, so it can show a clash ("that time is taken") inside this dialog through `error`.
 */
export function BookDialog({ who, busy, error, onConfirm, onClose }: { who: string; busy: boolean; error: string | null; onConfirm: (c: BookChoice) => void; onClose: () => void }) {
  const [date, setDate] = useState(todayLocalISODate(1));
  const [time, setTime] = useState("10:00");
  const [typeId, setTypeId] = useState("");
  const [types, setTypes] = useState<BookingTypeOption[]>([]);

  useEffect(() => {
    let live = true;
    void fetch("/api/calendar/booking-types", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { types?: BookingTypeOption[] } | null) => {
        if (live && Array.isArray(d?.types)) setTypes(d.types.filter((t) => t.active !== false));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const valid = Boolean(date && time);
  return (
    <Dialog title={`Book ${who}`} description="Adds it to your calendar. They get their confirmation the same way as any booking." onClose={() => !busy && onClose()} size="sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          // The same wall-clock reading the calendar page uses for a booking made by hand.
          onConfirm({ startsAt: new Date(`${date}T${time}:00`).toISOString(), bookingTypeId: typeId || null });
        }}
      >
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Day" required>
            <Input type="date" value={date} min={todayLocalISODate()} onChange={(e) => setDate(e.target.value)} required />
          </Field>
          <Field label="Time" required>
            <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
          </Field>
        </div>
        {types.length > 0 && (
          <Field label="What for" hint="Optional. Sets how long it lasts." className="mt-3">
            <Select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
              <option value="">Just a time slot (30 minutes)</option>
              {types.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </Select>
          </Field>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" touch onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !valid}>
            {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Book
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
