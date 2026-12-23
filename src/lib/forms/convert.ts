import { query, queryOne, withRetry } from "@/lib/dsql";
import { createContact, getContact, updateContact, type ContactDTO } from "@/lib/crm/contacts";
import { ConvertError, nextLifecycle, type WantedStage } from "@/lib/crm/convert";
import { intakeContact } from "./submit";
import { getForm } from "./store";
import { contactFacts, type FormDTO, type SubmissionDTO } from "./types";

/**
 * From a form answer to a customer record, so it can be quoted or booked like a website enquiry. The record linked when
 * the form was sent is reused; otherwise one is matched or made from what was typed. An existing record is never
 * overwritten with form answers: anyone can type someone else's address.
 */

const TAG = "form enquiry";

/** What the person asked for: the first long-text answer on the form. */
export function submissionMessage(form: FormDTO, sub: Pick<SubmissionDTO, "answers">): string | null {
  for (const f of form.definition.steps.flatMap((s) => s.fields)) {
    const v = sub.answers[f.key];
    if (f.type === "textarea" && typeof v === "string" && v.trim()) return v.trim().slice(0, 2000);
  }
  return null;
}

export async function contactForSubmission(dataId: string, sub: SubmissionDTO, wanted: WantedStage): Promise<{ contact: ContactDTO; created: boolean; message: string | null }> {
  const form = await getForm(dataId, sub.form_id);
  if (!form) throw new ConvertError(404, "Form not found");
  const message = submissionMessage(form, sub);
  const done = async (contact: ContactDTO, created: boolean) => ({ contact: await advance(dataId, contact, wanted), created, message });

  // `contact_name` is empty when the linked record has since been removed.
  if (sub.contact_id && sub.contact_name !== null) {
    const linked = await getContact(dataId, sub.contact_id);
    if (linked) return done(linked, false);
  }

  const facts = contactFacts(form.definition, sub.answers);
  if (!facts.full_name && !facts.email && !facts.phone) throw new ConvertError(400, "This answer has no name, email or phone to make a customer from.");

  // With an email or phone, two clicks (or a second answer from the same person) agree on one record.
  const matched = await intakeContact(dataId, facts, { tags: [TAG], source: "form" });
  const id = matched
    ? matched.id
    : (await createContact(dataId, { full_name: facts.full_name ?? "Form enquiry", company: facts.company, role: facts.role, lifecycle: wanted, tags: [TAG], notes: message ? `Form enquiry: ${message}`.slice(0, 2000) : null })).id;
  let created = matched ? matched.created : true;

  // Two clicks at once can collide here; tried again, the second one finds the first one's record.
  const won = await withRetry(() =>
    queryOne<{ id: string }>(
      `UPDATE form_submissions SET contact_id = $3 WHERE user_id = $1 AND id = $2 AND contact_id IS NOT DISTINCT FROM $4::text RETURNING id`,
      [dataId, sub.id, id, sub.contact_id]
    )
  );
  let use = id;
  if (!won) {
    // Another click linked a record first: keep theirs and drop the one this click made.
    const now = await queryOne<{ contact_id: string | null }>(`SELECT contact_id FROM form_submissions WHERE user_id = $1 AND id = $2`, [dataId, sub.id]);
    if (now?.contact_id && now.contact_id !== id && (await getContact(dataId, now.contact_id))) {
      if (!matched) await query(`DELETE FROM crm_contacts WHERE id = $1 AND user_id = $2`, [id, dataId]);
      use = now.contact_id;
      created = false;
    }
  }
  const contact = await getContact(dataId, use);
  if (!contact) throw new ConvertError(404, "Customer not found");
  return done(contact, created);
}

async function advance(dataId: string, c: ContactDTO, wanted: WantedStage): Promise<ContactDTO> {
  const next = nextLifecycle(c.lifecycle, wanted);
  return next === c.lifecycle ? c : updateContact(dataId, c.id, { lifecycle: next });
}
