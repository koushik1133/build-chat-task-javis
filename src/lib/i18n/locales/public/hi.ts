import type { PublicMessages } from "./en";
import { booking_hi } from "./tr/booking.hi";
import { careers_hi } from "./tr/careers.hi";
import { chrome_hi } from "./tr/chrome.hi";
import { common_hi } from "./tr/common.hi";
import { crew_hi } from "./tr/crew.hi";
import { documents_hi } from "./tr/documents.hi";
import { engage_hi } from "./tr/engage.hi";
import { events_hi } from "./tr/events.hi";
import { expenses_hi } from "./tr/expenses.hi";
import { give_hi } from "./tr/give.hi";
import { learn_hi } from "./tr/learn.hi";
import { portal_hi } from "./tr/portal.hi";
import { portal2_hi } from "./tr/portal2.hi";
import { scheduling_hi } from "./tr/scheduling.hi";
import { shop_hi } from "./tr/shop.hi";
import { widget_hi } from "./tr/widget.hi";

export const hi: Partial<PublicMessages> = {
  ...booking_hi,
  ...careers_hi,
  ...chrome_hi,
  ...common_hi,
  ...crew_hi,
  ...documents_hi,
  ...engage_hi,
  ...events_hi,
  ...expenses_hi,
  ...give_hi,
  ...learn_hi,
  ...portal_hi,
  ...portal2_hi,
  ...scheduling_hi,
  ...shop_hi,
  ...widget_hi,
};
