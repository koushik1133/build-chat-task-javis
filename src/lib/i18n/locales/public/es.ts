import type { PublicMessages } from "./en";
import { booking_es } from "./tr/booking.es";
import { careers_es } from "./tr/careers.es";
import { chrome_es } from "./tr/chrome.es";
import { common_es } from "./tr/common.es";
import { crew_es } from "./tr/crew.es";
import { documents_es } from "./tr/documents.es";
import { engage_es } from "./tr/engage.es";
import { events_es } from "./tr/events.es";
import { expenses_es } from "./tr/expenses.es";
import { give_es } from "./tr/give.es";
import { learn_es } from "./tr/learn.es";
import { portal_es } from "./tr/portal.es";
import { portal2_es } from "./tr/portal2.es";
import { scheduling_es } from "./tr/scheduling.es";
import { shop_es } from "./tr/shop.es";
import { widget_es } from "./tr/widget.es";

export const es: Partial<PublicMessages> = {
  ...booking_es,
  ...careers_es,
  ...chrome_es,
  ...common_es,
  ...crew_es,
  ...documents_es,
  ...engage_es,
  ...events_es,
  ...expenses_es,
  ...give_es,
  ...learn_es,
  ...portal_es,
  ...portal2_es,
  ...scheduling_es,
  ...shop_es,
  ...widget_es,
};
