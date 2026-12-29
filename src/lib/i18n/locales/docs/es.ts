import type { DocsMessages } from "./en";
import { emailEs } from "./source/email";
import { notifyEs } from "./source/notify";
import { pdfEs } from "./source/pdf";
import { payflexEs } from "./tr/payflex.es";
import { securityMailEs } from "./tr/security.es";
import { momentsEs } from "./tr/moments.es";
import { visitsEs } from "./tr/visits.es";
import { classpayMailTr } from "./tr/classpay";
import { repeatMailTr } from "./tr/repeat";
import { followupMailTr } from "./tr/followups";

export const es: Partial<DocsMessages> = { ...classpayMailTr.es, ...repeatMailTr.es, ...followupMailTr.es, ...pdfEs, ...payflexEs, ...notifyEs, ...emailEs, ...momentsEs, ...visitsEs, ...securityMailEs,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
  "email.ticketReply.portal": "Para responder, abra esta solicitud en su portal de cliente:\n{url}\n\nEste enlace es privado, así que no reenvíe este correo.",
};
