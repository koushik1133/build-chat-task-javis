import type { DocsMessages } from "./en";
import { emailPt } from "./source/email";
import { notifyPt } from "./source/notify";
import { pdfPt } from "./source/pdf";
import { payflexPt } from "./tr/payflex.pt";
import { securityMailPt } from "./tr/security.pt";
import { momentsPt } from "./tr/moments.pt";

export const pt: Partial<DocsMessages> = { ...pdfPt, ...payflexPt, ...notifyPt, ...emailPt, ...momentsPt, ...securityMailPt,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
