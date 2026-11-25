import type { DocsMessages } from "./en";
import { emailZh } from "./source/email";
import { notifyZh } from "./source/notify";

export const zh: Partial<DocsMessages> = { ...notifyZh, ...emailZh,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
