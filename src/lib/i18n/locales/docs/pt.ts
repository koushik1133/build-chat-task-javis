import type { DocsMessages } from "./en";
import { emailPt } from "./source/email";
import { notifyPt } from "./source/notify";
import { pdfPt } from "./source/pdf";
import { payflexPt } from "./tr/payflex.pt";
import { securityMailPt } from "./tr/security.pt";
import { momentsPt } from "./tr/moments.pt";
import { visitsPt } from "./tr/visits.pt";
import { classpayMailTr } from "./tr/classpay";

export const pt: Partial<DocsMessages> = { ...classpayMailTr.pt, ...pdfPt, ...payflexPt, ...notifyPt, ...emailPt, ...momentsPt, ...visitsPt, ...securityMailPt,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
