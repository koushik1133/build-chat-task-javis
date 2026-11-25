import type { DocsMessages } from "./en";
import { emailAr } from "./source/email";
import { notifyAr } from "./source/notify";

export const ar: Partial<DocsMessages> = { ...notifyAr, ...emailAr,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
};
