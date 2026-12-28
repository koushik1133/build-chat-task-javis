import type { DocsMessages } from "./en";
import { emailEs } from "./source/email";
import { notifyEs } from "./source/notify";
import { pdfEs } from "./source/pdf";
import { payflexEs } from "./tr/payflex.es";
import { securityMailEs } from "./tr/security.es";
import { momentsEs } from "./tr/moments.es";
import { visitsEs } from "./tr/visits.es";
import { classpayMailTr } from "./tr/classpay";

export const es: Partial<DocsMessages> = { ...classpayMailTr.es, ...pdfEs, ...payflexEs, ...notifyEs, ...emailEs, ...momentsEs, ...visitsEs, ...securityMailEs,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
