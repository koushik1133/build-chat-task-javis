/** Landing page copy. Every capability named here exists in the product; people and jobs are labelled examples. */

export const SIGN_UP = "/login?tab=signup";

export interface Moment {
  time: string;
  lost: string;
  kept: string;
}

export const MOMENTS: Moment[] = [
  { time: "Tuesday, 9:12 am", lost: "A new customer calls while you are with someone else. They try the next name on the list.", kept: "The receptionist answers for you and offers them a time." },
  { time: "Tuesday, 2:05 pm", lost: "The address is in a message, the notes are on paper, and your team member has neither.", kept: "The job opens on their phone with the address, the notes and the parts." },
  { time: "Wednesday, 6:40 pm", lost: "You meant to send the quote today. You are still writing it after dinner.", kept: "A draft quote is waiting with the details filled in. You check it and press send." },
  { time: "Friday, 4:30 pm", lost: "The work is done. Nobody has sent the invoice.", kept: "One click turns the finished job into an invoice, with the parts and time already on it." },
];

export interface Stage {
  id: string;
  step: string;
  page: string;
  title: string;
  customer: { heading: string; lines: string[]; action?: string };
  you: { heading: string; lines: string[]; status: string };
  carries: string;
}

export const STAGES: Stage[] = [
  {
    id: "hello", step: "They reach out", page: "Messages", title: "A message comes in, and someone answers",
    customer: { heading: "Text message", lines: ["Hi, our kitchen tap is leaking. Can anyone come this week?", "Yes. We have Thursday at 10 or 2. Which suits you?", "Thursday at 10 please."] },
    you: { heading: "Maya Okafor", lines: ["New customer, came in by text", "Wants: kitchen tap repair", "Reply drafted for you, or sent if you allow it"], status: "Answered" },
    carries: "Her name, number and what she needs are saved. Nobody types them again.",
  },
  {
    id: "book", step: "They book", page: "Calendar", title: "The visit lands on the right person",
    customer: { heading: "You are booked", lines: ["Thursday, 10:00 am", "Daniel will be with you", "Need another time? Use the link below"], action: "Change time" },
    you: { heading: "Thursday", lines: ["10:00  Maya Okafor, tap repair", "Daniel is on shift and free", "Van 2 is free"], status: "Confirmed" },
    carries: "Daniel already has her address and the conversation that led here.",
  },
  {
    id: "quote", step: "They agree a price", page: "Quotes", title: "The price is clear before work starts",
    customer: { heading: "Quote for tap repair", lines: ["Labour, 1 hour   $85.00", "Mixer cartridge   $32.00", "Total   $117.00"], action: "Sign and accept" },
    you: { heading: "Quote Q 1042", lines: ["Sent 10:24, opened 10:26", "Signed by Maya Okafor", "Part held for this job"], status: "Accepted" },
    carries: "The accepted lines become the job sheet and, later, the invoice.",
  },
  {
    id: "work", step: "The work gets done", page: "Dispatch", title: "Your team knows exactly what to do",
    customer: { heading: "Daniel is on his way", lines: ["Arriving in about 15 minutes", "Reply to this text to reach us"] },
    you: { heading: "Job sheet", lines: ["Water off and checked", "Cartridge replaced, photo added", "Customer signed on the phone"], status: "Completed" },
    carries: "Finishing the job takes the part out of stock and logs the hour.",
  },
  {
    id: "paid", step: "They pay", page: "Invoices", title: "You get paid without chasing",
    customer: { heading: "Invoice $117.00", lines: ["Tap repair, Thursday", "Pay by card in one tap", "Receipt sent by email"], action: "Pay $117.00" },
    you: { heading: "Invoice 2088", lines: ["Made from the job sheet in one click", "Paid Thursday, 11:52 am", "Reminders stopped on their own"], status: "Paid" },
    carries: "The payment is matched to the invoice and posted to your books.",
  },
  {
    id: "again", step: "They come back", page: "Customer record", title: "Next time, you already know them",
    customer: { heading: "How did we do?", lines: ["Thanks Maya. One tap to rate us.", "Book again any time from this link"], action: "Rate this visit" },
    you: { heading: "Maya Okafor", lines: ["1 visit, $117.00 paid", "Every message, quote and photo", "Next: yearly check, if she agrees"], status: "Regular" },
    carries: "When she writes again, the whole story opens with her name.",
  },
];

export interface Trade {
  id: string;
  name: string;
  worry: string;
  day: { when: string; what: string; page: string }[];
}

export const TRADES: Trade[] = [
  { id: "home", name: "Home services", worry: "Jobs slip between the phone, the van and the invoice.", day: [
    { when: "Morning", what: "Enquiries answered and visits booked around who is on shift", page: "Messages, Calendar" },
    { when: "Midday", what: "Job sheets, checklists, parts and signatures on the phone", page: "Dispatch" },
    { when: "Evening", what: "Finished jobs become invoices, reminders go out on schedule", page: "Invoices" } ] },
  { id: "salon", name: "Salon or clinic", worry: "Empty chairs from late cancellations, and a full waiting list on paper.", day: [
    { when: "Morning", what: "A cancelled slot is offered to the next person waiting", page: "Calendar" },
    { when: "Midday", what: "Checkout with products, gift cards and loyalty points", page: "Point of sale" },
    { when: "Evening", what: "Thank you messages and rebooking links go out", page: "Marketing" } ] },
  { id: "shop", name: "Shop or maker", worry: "The shelf, the website and the spreadsheet never agree.", day: [
    { when: "Morning", what: "Online and counter sales draw from the same stock", page: "Point of sale, Orders" },
    { when: "Midday", what: "Low items suggest what to buy or make next", page: "Inventory, Manufacturing" },
    { when: "Evening", what: "The till is counted and the day is in your books", page: "Books" } ] },
  { id: "studio", name: "Studio or training", worry: "Memberships, classes and courses live in three different places.", day: [
    { when: "Morning", what: "Class lists, check in and passes in one view", page: "Classes" },
    { when: "Midday", what: "Members bill on their date, failed cards are retried", page: "Memberships" },
    { when: "Evening", what: "Course lessons open and certificates are issued", page: "Learning" } ] },
  { id: "agency", name: "Agency or consultancy", worry: "Good work, late invoices, and contracts nobody can find.", day: [
    { when: "Morning", what: "Proposals signed online and turned into projects", page: "Quotes, Projects" },
    { when: "Midday", what: "Client requests tracked against agreed response times", page: "Helpdesk" },
    { when: "Evening", what: "Hours become invoices, renewals flagged in time", page: "Contracts, Invoices" } ] },
  { id: "cause", name: "Nonprofit", worry: "Donors give once, and thanking them properly takes all week.", day: [
    { when: "Morning", what: "Gifts arrive with receipts sent automatically", page: "Fundraising" },
    { when: "Midday", what: "Event tickets sold and checked in at the door", page: "Events" },
    { when: "Evening", what: "Regular gifts, pledges and reports up to date", page: "Fundraising, Reports" } ] },
];

export const FAQS: { q: string; a: string }[] = [
  { q: "Do I have to use all of it?", a: "No. Start with the one thing that hurts, such as answering messages or sending invoices. You can turn on other parts whenever you need them." },
  { q: "Will I have to type my customers in again?", a: "No. Upload a spreadsheet and KernelHub suggests where each column goes. You see a trial run before anything is saved." },
  { q: "What does my customer need to install?", a: "Nothing. They get ordinary texts, emails and links that open in their browser to book, sign and pay." },
  { q: "Does the AI talk to my customers without me?", a: "Only if you allow it. You choose whether it drafts, asks for your approval, or replies by itself. Anything sensitive waits for a person." },
  { q: "Can my team use it on their phones?", a: "Yes. Field staff open a private link with their jobs, checklists and signatures. There is no app store download." },
  { q: "What if I already use accounting software?", a: "Keep it. KernelHub can connect to QuickBooks or Xero, or keep the books itself if you have none." },
  { q: "Does it work outside English?", a: "Customer pages are available in ten languages, including Arabic with right to left layout. You also choose your currency and time zone." },
  { q: "What happens after the trial?", a: "You keep your data. Your workspace moves to the Free plan unless you pick a paid one. No card is needed to start." },
];
