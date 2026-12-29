/** English source strings: the follow-up on an unanswered quote and the emailed account statement (`docs` catalog). */
export const followupMail = {
  "email.quoteFollowUp.subject": "Your quote {number} from {from}",
  "email.quoteFollowUp.body": "{greeting}\n\nWe wanted to check that you received quote {number} for {amount}.\n\nYou can read it, accept it or decline it here: {url}\n\n{validLine}If you have any questions, just ask us.\n\n{from}",
  "email.accountStatement.subject": "Your account with {from}",
  "email.accountStatement.body": "{greeting}\n\nHere is what is still to pay on your account with {from}:\n\n{balances}\n\n{overdueLine}See your invoices and pay them here: {url}\n\nThis link is personal to you, so please do not forward it. If you have already paid, thank you, and please ignore this message.\n\n{from}",
  "email.accountStatement.line": "{amount} (open invoices: {count})",
  "email.accountStatement.overdueLine": "Invoices past their due date: {count}\n\n",
} as const;
