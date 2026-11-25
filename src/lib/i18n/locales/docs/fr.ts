import type { DocsMessages } from "./en";
import { emailFr } from "./source/email";
import { notifyFr } from "./source/notify";
import { pdfFr } from "./source/pdf";

export const fr: Partial<DocsMessages> = { ...pdfFr, ...notifyFr, ...emailFr,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
