import { tableExists } from "@/lib/table-exists";
import { rollTerms, syncPendingSignatures } from "./lifecycle";
import { sendObligationReminders } from "./obligations";

/**
 * Cron hook (hourly is enough; idempotent at any cadence):
 * 1. pull finished signatures into their contracts (`contract.signed`),
 * 2. activate started terms, auto-renew or expire ended ones (`contract.expired`),
 * 3. fire due obligation / notice / renewal reminders once (task + in-app +
 *    email, `contract.renewal_due`).
 * Every step claims rows with conditional UPDATEs, so overlapping ticks are safe.
 */
export async function runContractSweep(limit = 200, now: Date = new Date()): Promise<{ signatures: number; activated: number; renewed: number; expired: number; reminders: number; tasks: number }> {
  const out = { signatures: 0, activated: 0, renewed: 0, expired: 0, reminders: 0, tasks: 0 };
  if (!(await tableExists("contracts"))) return out;
  try {
    out.signatures = (await syncPendingSignatures(limit, now)).synced;
  } catch (err) {
    console.error("[contracts] signature sync failed", err);
  }
  try {
    const t = await rollTerms(limit, now);
    out.activated = t.activated;
    out.renewed = t.renewed;
    out.expired = t.expired;
  } catch (err) {
    console.error("[contracts] term roll failed", err);
  }
  try {
    const r = await sendObligationReminders(limit, now);
    out.reminders = r.reminded;
    out.tasks = r.tasks;
  } catch (err) {
    console.error("[contracts] reminders failed", err);
  }
  return out;
}
