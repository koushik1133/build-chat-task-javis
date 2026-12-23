import type { DocsMessages } from "./en";
import { emailDe } from "./source/email";
import { notifyDe } from "./source/notify";
import { pdfDe } from "./source/pdf";
import { payflexDe } from "./tr/payflex.de";
import { securityMailDe } from "./tr/security.de";
import { momentsDe } from "./tr/moments.de";
import { visitsDe } from "./tr/visits.de";
import { classpayMailTr } from "./tr/classpay";

export const de: Partial<DocsMessages> = { ...classpayMailTr.de, ...pdfDe, ...payflexDe, ...notifyDe, ...emailDe, ...momentsDe, ...visitsDe, ...securityMailDe,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
