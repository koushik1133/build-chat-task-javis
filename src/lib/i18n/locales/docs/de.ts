import type { DocsMessages } from "./en";
import { emailDe } from "./source/email";
import { notifyDe } from "./source/notify";
import { pdfDe } from "./source/pdf";
import { payflexDe } from "./tr/payflex.de";
import { securityMailDe } from "./tr/security.de";
import { momentsDe } from "./tr/moments.de";
import { visitsDe } from "./tr/visits.de";

export const de: Partial<DocsMessages> = { ...pdfDe, ...payflexDe, ...notifyDe, ...emailDe, ...momentsDe, ...visitsDe, ...securityMailDe,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
