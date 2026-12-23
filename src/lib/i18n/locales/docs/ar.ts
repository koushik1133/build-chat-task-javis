import type { DocsMessages } from "./en";
import { emailAr } from "./source/email";
import { notifyAr } from "./source/notify";
import { payflexAr } from "./tr/payflex.ar";
import { securityMailAr } from "./tr/security.ar";
import { momentsAr } from "./tr/moments.ar";
import { visitsAr } from "./tr/visits.ar";
import { classpayMailTr } from "./tr/classpay";

export const ar: Partial<DocsMessages> = { ...classpayMailTr.ar, ...notifyAr, ...emailAr, ...momentsAr, ...visitsAr, ...securityMailAr, ...payflexAr,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
