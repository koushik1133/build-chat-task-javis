import type { DocsMessages } from "./en";
import { emailDe } from "./source/email";
import { notifyDe } from "./source/notify";
import { pdfDe } from "./source/pdf";

export const de: Partial<DocsMessages> = { ...pdfDe, ...notifyDe, ...emailDe,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
