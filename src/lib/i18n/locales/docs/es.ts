import type { DocsMessages } from "./en";
import { emailEs } from "./source/email";
import { notifyEs } from "./source/notify";
import { pdfEs } from "./source/pdf";

export const es: Partial<DocsMessages> = { ...pdfEs, ...notifyEs, ...emailEs,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
