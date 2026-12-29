import type { DocsMessages } from "./en";
import { emailDe } from "./source/email";
import { notifyDe } from "./source/notify";
import { pdfDe } from "./source/pdf";
import { payflexDe } from "./tr/payflex.de";
import { securityMailDe } from "./tr/security.de";
import { momentsDe } from "./tr/moments.de";
import { visitsDe } from "./tr/visits.de";
import { classpayMailTr } from "./tr/classpay";
import { repeatMailTr } from "./tr/repeat";
import { followupMailTr } from "./tr/followups";

export const de: Partial<DocsMessages> = { ...classpayMailTr.de, ...repeatMailTr.de, ...followupMailTr.de, ...pdfDe, ...payflexDe, ...notifyDe, ...emailDe, ...momentsDe, ...visitsDe, ...securityMailDe,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
  "email.ticketReply.portal": "Um zu antworten, öffnen Sie diese Anfrage in Ihrem Kundenportal:\n{url}\n\nDieser Link ist nur für Sie bestimmt. Bitte leiten Sie diese E-Mail nicht weiter.",
};
