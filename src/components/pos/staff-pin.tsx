"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Empty, Loading } from "@/components/ui/feedback";
import { Select } from "@/components/ui/input";
import { posFetch } from "./api";

interface StaffOption {
  id: string;
  name: string;
  manager: boolean;
  has_pin: boolean;
}

export function PinPad({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-2">
      <p className="text-center text-2xl tracking-[0.5em]" aria-live="polite" aria-label={`${value.length} digits entered`}>{"•".repeat(value.length) || " "}</p>
      <div className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0", "⌫"].map((d) => (
          <button key={d} type="button" className="min-h-14 rounded-lg border border-border text-xl" aria-label={d === "C" ? "Clear" : d === "⌫" ? "Delete digit" : d} onClick={() => onChange(d === "C" ? "" : d === "⌫" ? value.slice(0, -1) : value.length < 6 ? value + d : value)}>{d}</button>
        ))}
      </div>
    </div>
  );
}

/** Staff who have a till PIN. */
export function useStaffList() {
  const [staff, setStaff] = useState<StaffOption[] | null>(null);
  useEffect(() => {
    void posFetch<{ staff: StaffOption[] }>("/api/pos/staff-pin").then((r) => setStaff(r.staff.filter((s) => s.has_pin))).catch(() => setStaff([]));
  }, []);
  return staff;
}

/** A manager picks their name and types their PIN; `description` says what they are approving. */
export function ManagerApproval({ description, onClose, onApprove }: { description: string; onClose: () => void; onApprove: (a: { staff_id: string; pin: string }) => void }) {
  const staff = useStaffList();
  const managers = (staff ?? []).filter((s) => s.manager);
  const [who, setWho] = useState("");
  const [pin, setPin] = useState("");
  return (
    <Dialog title="Manager approval" description={description} onClose={onClose} size="sm">
      {!staff ? <Loading /> : managers.length === 0 ? <Empty title="No manager PINs" text="Ask a workspace manager to set a manager PIN, or sign in as a manager." /> : (
        <div className="space-y-3">
          <Select aria-label="Manager" value={who} onChange={(e) => setWho(e.target.value)} className="h-12">
            <option value="">Choose manager…</option>
            {managers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <PinPad value={pin} onChange={setPin} />
        </div>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" className="h-12" onClick={onClose}>Cancel</Button>
        <Button type="button" className="h-12" disabled={!who || pin.length < 4} onClick={() => onApprove({ staff_id: who, pin })}>Approve</Button>
      </DialogFooter>
    </Dialog>
  );
}
