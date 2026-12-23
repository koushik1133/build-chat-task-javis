import type { PublicMessages } from "./en";
import { booking_es } from "./tr/booking.es";
import { careers_es } from "./tr/careers.es";
import { chrome_es } from "./tr/chrome.es";
import { clock_es } from "./tr/clock.es";
import { common_es } from "./tr/common.es";
import { crew_es } from "./tr/crew.es";
import { dine_es } from "./tr/dine.es";
import { documents_es } from "./tr/documents.es";
import { engage_es } from "./tr/engage.es";
import { events_es } from "./tr/events.es";
import { expenses_es } from "./tr/expenses.es";
import { forms_es } from "./tr/forms.es";
import { give_es } from "./tr/give.es";
import { learn_es } from "./tr/learn.es";
import { payflex_es } from "./tr/payflex.es";
import { portal_es } from "./tr/portal.es";
import { portal2_es } from "./tr/portal2.es";
import { property_es } from "./tr/property.es";
import { scheduling_es } from "./tr/scheduling.es";
import { shop_es } from "./tr/shop.es";
import { widget_es } from "./tr/widget.es";
import { visit_es } from "./tr/visit.es";
import { classpayTr } from "./tr/classpay";

export const es: Partial<PublicMessages> = { ...classpayTr.es,
  ...dine_es,
  ...booking_es,
  ...careers_es,
  ...chrome_es,
  ...clock_es,
  ...common_es,
  ...crew_es,
  ...documents_es,
  ...engage_es,
  ...events_es,
  ...expenses_es,
  ...forms_es,
  ...give_es,
  ...learn_es,
  ...payflex_es,
  ...portal_es,
  ...portal2_es,
  ...property_es,
  ...scheduling_es,
  ...shop_es,
  ...widget_es,
  ...visit_es,
};
