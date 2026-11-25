import type { DocsMessages } from "./en";
import { emailPt } from "./source/email";
import { notifyPt } from "./source/notify";
import { pdfPt } from "./source/pdf";

export const pt: Partial<DocsMessages> = { ...pdfPt, ...notifyPt, ...emailPt,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
