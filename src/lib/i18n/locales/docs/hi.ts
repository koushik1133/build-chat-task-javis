import type { DocsMessages } from "./en";
import { emailHi } from "./source/email";
import { notifyHi } from "./source/notify";
import { payflexHi } from "./tr/payflex.hi";
import { securityMailHi } from "./tr/security.hi";
import { momentsHi } from "./tr/moments.hi";
import { visitsHi } from "./tr/visits.hi";
import { classpayMailTr } from "./tr/classpay";

export const hi: Partial<DocsMessages> = { ...classpayMailTr.hi, ...notifyHi, ...emailHi, ...momentsHi, ...visitsHi, ...securityMailHi, ...payflexHi,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
