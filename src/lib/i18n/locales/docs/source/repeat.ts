/** English source strings: repeating appointments and the reminder to book again (`docs` catalog). */
export const repeatMail = {
  "email.bookingSeries.subject": "Confirmed: your {label} dates",
  "email.bookingSeries.body": "Hi {name},\n\nYour {label} is booked for these dates:\n\n{dates}\n",
  "email.bookingSeriesCancelled.subject": "Cancelled: your {label} dates",
  "email.bookingSeriesCancelled.body": "Hi {name},\n\nThese {label} dates have been cancelled:\n\n{dates}{reasonLine}\n",
  "email.bookingSeriesMoved.subject": "Rescheduled: your {label} dates",
  "email.bookingSeriesMoved.body": "Hi {name},\n\nYour {label} dates have moved. The new times are:\n\n{dates}\n",
  "email.rebookReminder.subject": "Time to book your next {service}?",
  "email.rebookReminder.body": "Hi {name},\n\nIt has been a while since your last {service}. You can pick your next time here:\n\n[Book a time]({url})\n\n{business}",
  "email.rebookReminder.unsubscribe": "Unsubscribe",
} as const;
