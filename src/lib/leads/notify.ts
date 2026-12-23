import { deliverInAppNow, enqueueNotification } from "@/lib/notifications/outbox";
import { parseLeadData } from "./parse";

/**
 * Tell the business in the app that a website enquiry arrived. Never throws: the enquiry is already stored, and the
 * visitor must not see an error because the alert could not be written.
 */
export async function notifyNewEnquiry(dataId: string, lead: { id: string; data: string | Record<string, unknown> }): Promise<void> {
  try {
    const fields = parseLeadData(lead.data);
    const who = (fields.name ?? fields.email ?? fields.phone ?? "Someone").slice(0, 120);
    const href = `/leads?lead=${encodeURIComponent(lead.id)}`;
    const id = await enqueueNotification(dataId, { channel: "in_app", recipient: dataId, subject: "New website enquiry", body: `${who} sent a message.`, data: { kind: "lead.captured", category: "system", href, url: href } });
    await deliverInAppNow(dataId, id);
  } catch (err) {
    console.error("[leads] notification failed:", err);
  }
}
