import type { DocsMessages } from "./en";
import { emailJa } from "./source/email";
import { notifyJa } from "./source/notify";
import { payflexJa } from "./tr/payflex.ja";
import { securityMailJa } from "./tr/security.ja";
import { momentsJa } from "./tr/moments.ja";
import { visitsJa } from "./tr/visits.ja";

export const ja: Partial<DocsMessages> = { ...notifyJa, ...emailJa, ...momentsJa, ...visitsJa, ...securityMailJa, ...payflexJa,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
