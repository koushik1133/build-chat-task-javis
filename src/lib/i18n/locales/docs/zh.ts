import type { DocsMessages } from "./en";
import { emailZh } from "./source/email";
import { notifyZh } from "./source/notify";
import { payflexZh } from "./tr/payflex.zh";
import { securityMailZh } from "./tr/security.zh";
import { momentsZh } from "./tr/moments.zh";

export const zh: Partial<DocsMessages> = { ...notifyZh, ...emailZh, ...momentsZh, ...securityMailZh, ...payflexZh,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
