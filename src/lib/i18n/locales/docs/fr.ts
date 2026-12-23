import type { DocsMessages } from "./en";
import { emailFr } from "./source/email";
import { notifyFr } from "./source/notify";
import { pdfFr } from "./source/pdf";
import { payflexFr } from "./tr/payflex.fr";
import { securityMailFr } from "./tr/security.fr";
import { momentsFr } from "./tr/moments.fr";
import { visitsFr } from "./tr/visits.fr";
import { classpayMailTr } from "./tr/classpay";

export const fr: Partial<DocsMessages> = { ...classpayMailTr.fr, ...pdfFr, ...payflexFr, ...notifyFr, ...emailFr, ...momentsFr, ...visitsFr, ...securityMailFr,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
