import type { DocsMessages } from "./en";
import { emailId } from "./source/email";
import { notifyId } from "./source/notify";
import { pdfId } from "./source/pdf";
import { payflexId } from "./tr/payflex.id";
import { securityMailId } from "./tr/security.id";
import { momentsId } from "./tr/moments.id";
import { visitsId } from "./tr/visits.id";

export const id: Partial<DocsMessages> = { ...pdfId, ...payflexId, ...notifyId, ...emailId, ...momentsId, ...visitsId, ...securityMailId,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
