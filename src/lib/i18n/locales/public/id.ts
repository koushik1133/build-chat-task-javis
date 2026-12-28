import type { PublicMessages } from "./en";
import { booking_id } from "./tr/booking.id";
import { careers_id } from "./tr/careers.id";
import { chrome_id } from "./tr/chrome.id";
import { clock_id } from "./tr/clock.id";
import { common_id } from "./tr/common.id";
import { crew_id } from "./tr/crew.id";
import { dine_id } from "./tr/dine.id";
import { documents_id } from "./tr/documents.id";
import { engage_id } from "./tr/engage.id";
import { events_id } from "./tr/events.id";
import { expenses_id } from "./tr/expenses.id";
import { forms_id } from "./tr/forms.id";
import { give_id } from "./tr/give.id";
import { learn_id } from "./tr/learn.id";
import { payflex_id } from "./tr/payflex.id";
import { portal_id } from "./tr/portal.id";
import { portal2_id } from "./tr/portal2.id";
import { property_id } from "./tr/property.id";
import { scheduling_id } from "./tr/scheduling.id";
import { shop_id } from "./tr/shop.id";
import { widget_id } from "./tr/widget.id";
import { visit_id } from "./tr/visit.id";
import { classpayTr } from "./tr/classpay";

export const id: Partial<PublicMessages> = { ...classpayTr.id,
  ...dine_id,
  ...booking_id,
  ...careers_id,
  ...chrome_id,
  ...clock_id,
  ...common_id,
  ...crew_id,
  ...documents_id,
  ...engage_id,
  ...events_id,
  ...expenses_id,
  ...forms_id,
  ...give_id,
  ...learn_id,
  ...payflex_id,
  ...portal_id,
  ...portal2_id,
  ...property_id,
  ...scheduling_id,
  ...shop_id,
  ...widget_id,
  ...visit_id,
};
