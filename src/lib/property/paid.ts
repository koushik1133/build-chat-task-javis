import { tableExists } from "@/lib/table-exists";
import { syncDepositForInvoice } from "./deposits";
import { onStayInvoicePaid } from "./stays";

/** Called (dynamic import, inside try/catch) when an invoice becomes paid. Idempotent. */
export async function onPaidForProperty(dataId: string, invoiceId: string): Promise<void> {
  if (!(await tableExists("prop_stays"))) return;
  await onStayInvoicePaid(dataId, invoiceId);
  await syncDepositForInvoice(dataId, invoiceId);
}

/** A checkout paid after a stay's hold lapsed. False for anything that is not a stay. */
export async function reopenLapsedPropertyInvoice(dataId: string, invoiceId: string): Promise<boolean> {
  if (!(await tableExists("prop_stays"))) return false;
  const { reopenLapsedStay } = await import("./stays");
  return reopenLapsedStay(dataId, invoiceId);
}
