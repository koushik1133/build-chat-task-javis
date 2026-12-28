import type { PublicMessages } from "./en";
import { booking_de } from "./tr/booking.de";
import { careers_de } from "./tr/careers.de";
import { chrome_de } from "./tr/chrome.de";
import { clock_de } from "./tr/clock.de";
import { common_de } from "./tr/common.de";
import { crew_de } from "./tr/crew.de";
import { dine_de } from "./tr/dine.de";
import { documents_de } from "./tr/documents.de";
import { engage_de } from "./tr/engage.de";
import { events_de } from "./tr/events.de";
import { expenses_de } from "./tr/expenses.de";
import { forms_de } from "./tr/forms.de";
import { give_de } from "./tr/give.de";
import { learn_de } from "./tr/learn.de";
import { payflex_de } from "./tr/payflex.de";
import { portal_de } from "./tr/portal.de";
import { portal2_de } from "./tr/portal2.de";
import { property_de } from "./tr/property.de";
import { scheduling_de } from "./tr/scheduling.de";
import { shop_de } from "./tr/shop.de";
import { widget_de } from "./tr/widget.de";
import { visit_de } from "./tr/visit.de";
import { classpayTr } from "./tr/classpay";

export const de: Partial<PublicMessages> = { ...classpayTr.de,
  ...dine_de,
  ...booking_de,
  ...careers_de,
  ...chrome_de,
  ...clock_de,
  ...common_de,
  ...crew_de,
  ...documents_de,
  ...engage_de,
  ...events_de,
  ...expenses_de,
  ...forms_de,
  ...give_de,
  ...learn_de,
  ...payflex_de,
  ...portal_de,
  ...portal2_de,
  ...property_de,
  ...scheduling_de,
  ...shop_de,
  ...widget_de,
  ...visit_de,
};
