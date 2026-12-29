import type { DocsMessages } from "./en";
import { emailHi } from "./source/email";
import { notifyHi } from "./source/notify";
import { payflexHi } from "./tr/payflex.hi";
import { securityMailHi } from "./tr/security.hi";
import { momentsHi } from "./tr/moments.hi";
import { visitsHi } from "./tr/visits.hi";
import { classpayMailTr } from "./tr/classpay";
import { repeatMailTr } from "./tr/repeat";
import { followupMailTr } from "./tr/followups";

export const hi: Partial<DocsMessages> = { ...classpayMailTr.hi, ...repeatMailTr.hi, ...followupMailTr.hi, ...notifyHi, ...emailHi, ...momentsHi, ...visitsHi, ...securityMailHi, ...payflexHi,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
  "email.ticketReply.portal": "जवाब देने के लिए, अपने ग्राहक पोर्टल में यह अनुरोध खोलें:\n{url}\n\nयह लिंक केवल आपके लिए है, इसलिए कृपया यह ईमेल किसी और को न भेजें।",
};
