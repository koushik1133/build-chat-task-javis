import type { PublicMessages } from "./en";
import { booking_pt } from "./tr/booking.pt";
import { careers_pt } from "./tr/careers.pt";
import { chrome_pt } from "./tr/chrome.pt";
import { clock_pt } from "./tr/clock.pt";
import { common_pt } from "./tr/common.pt";
import { crew_pt } from "./tr/crew.pt";
import { dine_pt } from "./tr/dine.pt";
import { documents_pt } from "./tr/documents.pt";
import { engage_pt } from "./tr/engage.pt";
import { events_pt } from "./tr/events.pt";
import { expenses_pt } from "./tr/expenses.pt";
import { forms_pt } from "./tr/forms.pt";
import { give_pt } from "./tr/give.pt";
import { learn_pt } from "./tr/learn.pt";
import { payflex_pt } from "./tr/payflex.pt";
import { portal_pt } from "./tr/portal.pt";
import { portal2_pt } from "./tr/portal2.pt";
import { property_pt } from "./tr/property.pt";
import { scheduling_pt } from "./tr/scheduling.pt";
import { shop_pt } from "./tr/shop.pt";
import { widget_pt } from "./tr/widget.pt";
import { visit_pt } from "./tr/visit.pt";
import { classpayTr } from "./tr/classpay";

export const pt: Partial<PublicMessages> = { ...classpayTr.pt,
  ...dine_pt,
  ...booking_pt,
  ...careers_pt,
  ...chrome_pt,
  ...clock_pt,
  ...common_pt,
  ...crew_pt,
  ...documents_pt,
  ...engage_pt,
  ...events_pt,
  ...expenses_pt,
  ...forms_pt,
  ...give_pt,
  ...learn_pt,
  ...payflex_pt,
  ...portal_pt,
  ...portal2_pt,
  ...property_pt,
  ...scheduling_pt,
  ...shop_pt,
  ...widget_pt,
  ...visit_pt,
};
