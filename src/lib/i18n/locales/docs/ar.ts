import type { DocsMessages } from "./en";
import { emailAr } from "./source/email";
import { notifyAr } from "./source/notify";
import { payflexAr } from "./tr/payflex.ar";
import { securityMailAr } from "./tr/security.ar";
import { momentsAr } from "./tr/moments.ar";
import { visitsAr } from "./tr/visits.ar";
import { classpayMailTr } from "./tr/classpay";
import { repeatMailTr } from "./tr/repeat";
import { followupMailTr } from "./tr/followups";

export const ar: Partial<DocsMessages> = { ...classpayMailTr.ar, ...repeatMailTr.ar, ...followupMailTr.ar, ...notifyAr, ...emailAr, ...momentsAr, ...visitsAr, ...securityMailAr, ...payflexAr,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
  "email.ticketReply.portal": "للرد، افتح هذا الطلب في بوابة العملاء الخاصة بك:\n{url}\n\nهذا الرابط خاص بك، لذا يُرجى عدم إعادة توجيه هذه الرسالة.",
};
