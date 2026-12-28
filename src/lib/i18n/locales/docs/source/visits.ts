/**
 * English source strings: `docs` catalog, `visits` fragment (reminders, class changes, waitlist offers, gift and pledge notices).
 * English output of the class, waitlist, job and gift messages is what the call sites sent before.
 */
export const visits = {
  "email.bookingReminder.subject": "Reminder: {label} on {when}",
  "email.bookingReminder.body": "Hi {name},\n\nA reminder of your {label} on {when}.\n\nIf you cannot make it, please let us know, or use the link in your confirmation.\n\n{from}",
  "email.bookingReminder.sms": "{from}: a reminder of your {label} on {when}.",

  "email.classReminder.subject": "Reminder: {class} on {when}",
  "email.classReminder.body": "Hi {name},\n\nA reminder that {class} starts {when}. See you there.\n",
  "email.class.yours": "your class",

  "email.classCancelled.subject": "Cancelled: {class} on {when}",
  "email.classCancelled.body": "Hi {name},\n\n{class} on {when} has been cancelled.{reasonLine}{creditLine}\n",
  "email.classCancelled.fallback": "The class",
  "email.classCancelled.reasonLine": "\n\nReason: {reason}",
  "email.classCancelled.creditLine": "\n\nYour session credit has been returned.",

  "email.waitlistOffer.subject": "A seat opened up: {class} on {when}",
  "email.waitlistOffer.body": "Hi {name},\n\nA seat opened up in {class} on {when}. Claim it within {minutes} minutes: {url}\n\nAfter that the seat goes to the next person on the waitlist.\n",
  "email.waitlistOffer.sms": "A seat opened up in {class} on {when}. Claim it within {minutes} minutes: {url}",

  "email.jobReminder.subject": "Visit reminder: {when}",
  "email.jobReminder.body": "Hi {name},\n\nReminder: your visit for {title} (job {number}) is scheduled for {when}.\n",
  "email.jobReminder.sms": "Reminder: your visit for {title} (job {number}) is scheduled for {when}.",
  "email.jobReminder.fallbackName": "there",

  "email.donationGiftFailed.subject": "We could not collect your gift to {org}",
  "email.donationGiftFailed.body": "Dear {donor_name},\n\nYour regular gift of {amount} did not go through. We will try again on {date}.\n\nIf your card has changed, reply to this email and we will help.\n\n{org}",
  "email.donationGiftStopped.subject": "Your regular gift to {org} has stopped",
  "email.donationGiftStopped.body": "Dear {donor_name},\n\nWe could not collect your regular gift of {amount} after several tries, so it has stopped. You are welcome to set it up again at any time.\n\nThank you for your support,\n{org}",
  "email.donationPledgeReminder.subject": "A reminder about your pledge to {org}",
  "email.donationPledgeReminder.body": "Dear {donor_name},\n\nThank you for your pledge. Your next instalment of {amount} is due on {date}.\n\nIf you have already given, thank you, and please ignore this note.\n\n{org}",
} as const;

export type VisitsTranslations = Record<keyof typeof visits, string>;
