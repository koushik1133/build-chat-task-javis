import type { DocsMessages } from "./en";
import { emailHi } from "./source/email";
import { notifyHi } from "./source/notify";

export const hi: Partial<DocsMessages> = { ...notifyHi, ...emailHi,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
