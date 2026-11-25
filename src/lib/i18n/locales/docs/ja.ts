import type { DocsMessages } from "./en";
import { emailJa } from "./source/email";
import { notifyJa } from "./source/notify";

export const ja: Partial<DocsMessages> = { ...notifyJa, ...emailJa,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
