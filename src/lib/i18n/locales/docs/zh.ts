import type { DocsMessages } from "./en";
import { emailZh } from "./source/email";
import { notifyZh } from "./source/notify";
import { payflexZh } from "./tr/payflex.zh";
import { securityMailZh } from "./tr/security.zh";
import { momentsZh } from "./tr/moments.zh";
import { visitsZh } from "./tr/visits.zh";
import { classpayMailTr } from "./tr/classpay";

export const zh: Partial<DocsMessages> = { ...classpayMailTr.zh, ...notifyZh, ...emailZh, ...momentsZh, ...visitsZh, ...securityMailZh, ...payflexZh,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
