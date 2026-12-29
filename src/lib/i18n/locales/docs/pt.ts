import type { DocsMessages } from "./en";
import { emailPt } from "./source/email";
import { notifyPt } from "./source/notify";
import { pdfPt } from "./source/pdf";
import { payflexPt } from "./tr/payflex.pt";
import { securityMailPt } from "./tr/security.pt";
import { momentsPt } from "./tr/moments.pt";
import { visitsPt } from "./tr/visits.pt";
import { classpayMailTr } from "./tr/classpay";
import { repeatMailTr } from "./tr/repeat";
import { followupMailTr } from "./tr/followups";

export const pt: Partial<DocsMessages> = { ...classpayMailTr.pt, ...repeatMailTr.pt, ...followupMailTr.pt, ...pdfPt, ...payflexPt, ...notifyPt, ...emailPt, ...momentsPt, ...visitsPt, ...securityMailPt,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
  "email.ticketReply.portal": "Para responder, abra esta solicitação no seu portal do cliente:\n{url}\n\nEste link é particular, por isso não encaminhe este e-mail.",
};
