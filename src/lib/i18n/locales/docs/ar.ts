import type { DocsMessages } from "./en";
import { emailAr } from "./source/email";
import { notifyAr } from "./source/notify";
import { payflexAr } from "./tr/payflex.ar";
import { securityMailAr } from "./tr/security.ar";
import { momentsAr } from "./tr/moments.ar";

export const ar: Partial<DocsMessages> = { ...notifyAr, ...emailAr, ...momentsAr, ...securityMailAr, ...payflexAr,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
