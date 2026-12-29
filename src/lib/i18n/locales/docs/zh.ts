import type { DocsMessages } from "./en";
import { emailZh } from "./source/email";
import { notifyZh } from "./source/notify";
import { payflexZh } from "./tr/payflex.zh";
import { securityMailZh } from "./tr/security.zh";
import { momentsZh } from "./tr/moments.zh";
import { visitsZh } from "./tr/visits.zh";
import { classpayMailTr } from "./tr/classpay";
import { repeatMailTr } from "./tr/repeat";
import { followupMailTr } from "./tr/followups";

export const zh: Partial<DocsMessages> = { ...classpayMailTr.zh, ...repeatMailTr.zh, ...followupMailTr.zh, ...notifyZh, ...emailZh, ...momentsZh, ...visitsZh, ...securityMailZh, ...payflexZh,
  "email.ticketReply.subject": "Re: {subject} [{number}]",
  "email.ticketReply.portal": "如需回复，请在您的客户门户中打开此请求：\n{url}\n\n此链接仅供您本人使用，请勿转发此邮件。",
};
