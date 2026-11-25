import type { PublicMessages } from "./en";
import { booking_id } from "./tr/booking.id";
import { careers_id } from "./tr/careers.id";
import { chrome_id } from "./tr/chrome.id";
import { common_id } from "./tr/common.id";
import { crew_id } from "./tr/crew.id";
import { documents_id } from "./tr/documents.id";
import { engage_id } from "./tr/engage.id";
import { events_id } from "./tr/events.id";
import { expenses_id } from "./tr/expenses.id";
import { give_id } from "./tr/give.id";
import { learn_id } from "./tr/learn.id";
import { portal_id } from "./tr/portal.id";
import { portal2_id } from "./tr/portal2.id";
import { scheduling_id } from "./tr/scheduling.id";
import { shop_id } from "./tr/shop.id";
import { widget_id } from "./tr/widget.id";

export const id: Partial<PublicMessages> = {
  ...booking_id,
  ...careers_id,
  ...chrome_id,
  ...common_id,
  ...crew_id,
  ...documents_id,
  ...engage_id,
  ...events_id,
  ...expenses_id,
  ...give_id,
  ...learn_id,
  ...portal_id,
  ...portal2_id,
  ...scheduling_id,
  ...shop_id,
  ...widget_id,
};
