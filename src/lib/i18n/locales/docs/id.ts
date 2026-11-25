import type { DocsMessages } from "./en";
import { emailId } from "./source/email";
import { notifyId } from "./source/notify";
import { pdfId } from "./source/pdf";

export const id: Partial<DocsMessages> = { ...pdfId, ...notifyId, ...emailId,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
