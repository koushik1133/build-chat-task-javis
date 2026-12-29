import type { DocsMessages } from "./en";
import { emailJa } from "./source/email";
import { notifyJa } from "./source/notify";
import { payflexJa } from "./tr/payflex.ja";
import { securityMailJa } from "./tr/security.ja";
import { momentsJa } from "./tr/moments.ja";
import { visitsJa } from "./tr/visits.ja";
import { classpayMailTr } from "./tr/classpay";
import { repeatMailTr } from "./tr/repeat";
import { followupMailTr } from "./tr/followups";

export const ja: Partial<DocsMessages> = { ...classpayMailTr.ja, ...repeatMailTr.ja, ...followupMailTr.ja, ...notifyJa, ...emailJa, ...momentsJa, ...visitsJa, ...securityMailJa, ...payflexJa,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
  "email.ticketReply.portal": "返信するには、お客様ポータルでこのリクエストを開いてください:\n{url}\n\nこのリンクはお客様専用です。このメールを転送しないでください。",
};
