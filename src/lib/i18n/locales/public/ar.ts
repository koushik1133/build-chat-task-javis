import type { PublicMessages } from "./en";
import { documentsAr } from "./documents/ar";
import { booking_ar } from "./tr/booking.ar";
import { careers_ar } from "./tr/careers.ar";
import { chrome_ar } from "./tr/chrome.ar";
import { clock_ar } from "./tr/clock.ar";
import { common_ar } from "./tr/common.ar";
import { crew_ar } from "./tr/crew.ar";
import { dine_ar } from "./tr/dine.ar";
import { engage_ar } from "./tr/engage.ar";
import { events_ar } from "./tr/events.ar";
import { expenses_ar } from "./tr/expenses.ar";
import { forms_ar } from "./tr/forms.ar";
import { give_ar } from "./tr/give.ar";
import { learn_ar } from "./tr/learn.ar";
import { payflex_ar } from "./tr/payflex.ar";
import { portal_ar } from "./tr/portal.ar";
import { portal2_ar } from "./tr/portal2.ar";
import { property_ar } from "./tr/property.ar";
import { scheduling_ar } from "./tr/scheduling.ar";
import { shop_ar } from "./tr/shop.ar";
import { widget_ar } from "./tr/widget.ar";
import { visit_ar } from "./tr/visit.ar";
import { classpayTr } from "./tr/classpay";

export const ar: Partial<PublicMessages> = { ...classpayTr.ar,
  ...dine_ar,
  ...documentsAr,
  ...booking_ar,
  ...careers_ar,
  ...chrome_ar,
  ...clock_ar,
  ...common_ar,
  ...crew_ar,
  ...engage_ar,
  ...events_ar,
  ...expenses_ar,
  ...forms_ar,
  ...give_ar,
  ...learn_ar,
  ...payflex_ar,
  ...portal_ar,
  ...portal2_ar,
  ...property_ar,
  ...scheduling_ar,
  ...shop_ar,
  ...widget_ar,
  ...visit_ar,
};
