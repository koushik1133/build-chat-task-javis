/** English source strings: paying for classes online (`docs` catalog). */
export const classpayMail = {
  "email.classHold.subject": "Pay to keep your place: {class} on {when}",
  "email.classHold.body": "Hi {name},\n\nWe are holding your place in {class} on {when} until {until}. Pay {amount} here to keep it: {url}\n\n{refundLine}\n\nCan't make it? {cancelUrl}\n",
  "email.classHold.again": "Hi {name},\n\nYou have a place in {class} on {when} that is not paid yet. Pay here to keep it: {url}\n",
  "email.classPaid.subject": "You're booked: {class} on {when}",
  "email.classPaid.body": "Hi {name},\n\nWe received {amount}. Your place in {class} on {when} is confirmed.{restLine}\n\n{refundLine}\n\nCan't make it? {url}\n",
  "email.classPaid.rest": "\n\nStill to pay: {amount}.",
  "email.classReleased.subject": "Your place was not kept: {class} on {when}",
  "email.classReleased.body": "Hi {name},\n\nWe did not receive your payment, so your place in {class} on {when} has been given back. You can book again here: {url}\n",
  "email.classMoneyBack.subject": "{amount} is on its way back to you",
  "email.classMoneyBack.body": "Hi {name},\n\n{reasonLine}We are returning {amount} for {class} on {when}. It can take a few days to reach you.\n",
  "email.classMoneyBack.twice": "You already had a place in this class.",
  "email.classMoneyBack.full": "The class was full by the time your payment arrived.",
  "email.classConfirm.payBody": "Hi {name},\n\nYour seat in {class} on {when} is not booked yet. Confirm it here: {url}\n\nWe use your membership or a prepaid session if you have one; otherwise you can pay online. The link works once and expires {expires}.{shopLine}\n\nIf you did not ask for this, ignore this email and nothing will be booked.\n",
} as const;
