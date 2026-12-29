import type { DocsMessages } from "./en";
import { emailFr } from "./source/email";
import { notifyFr } from "./source/notify";
import { pdfFr } from "./source/pdf";
import { payflexFr } from "./tr/payflex.fr";
import { securityMailFr } from "./tr/security.fr";
import { momentsFr } from "./tr/moments.fr";
import { visitsFr } from "./tr/visits.fr";
import { classpayMailTr } from "./tr/classpay";
import { repeatMailTr } from "./tr/repeat";
import { followupMailTr } from "./tr/followups";

export const fr: Partial<DocsMessages> = { ...classpayMailTr.fr, ...repeatMailTr.fr, ...followupMailTr.fr, ...pdfFr, ...payflexFr, ...notifyFr, ...emailFr, ...momentsFr, ...visitsFr, ...securityMailFr,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
  "email.ticketReply.portal": "Pour répondre, ouvrez cette demande dans votre espace client :\n{url}\n\nCe lien est privé : merci de ne pas transférer cet e-mail.",
};
