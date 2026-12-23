import type { PublicMessages } from "./en";
import { documentsFr } from "./documents/fr";
import { booking_fr } from "./tr/booking.fr";
import { careers_fr } from "./tr/careers.fr";
import { chrome_fr } from "./tr/chrome.fr";
import { clock_fr } from "./tr/clock.fr";
import { common_fr } from "./tr/common.fr";
import { crew_fr } from "./tr/crew.fr";
import { dine_fr } from "./tr/dine.fr";
import { engage_fr } from "./tr/engage.fr";
import { events_fr } from "./tr/events.fr";
import { expenses_fr } from "./tr/expenses.fr";
import { forms_fr } from "./tr/forms.fr";
import { give_fr } from "./tr/give.fr";
import { learn_fr } from "./tr/learn.fr";
import { payflex_fr } from "./tr/payflex.fr";
import { portal_fr } from "./tr/portal.fr";
import { portal2_fr } from "./tr/portal2.fr";
import { property_fr } from "./tr/property.fr";
import { scheduling_fr } from "./tr/scheduling.fr";
import { shop_fr } from "./tr/shop.fr";
import { widget_fr } from "./tr/widget.fr";
import { visit_fr } from "./tr/visit.fr";
import { classpayTr } from "./tr/classpay";

export const fr: Partial<PublicMessages> = { ...classpayTr.fr,
  ...dine_fr,
  ...documentsFr,
  ...booking_fr,
  ...careers_fr,
  ...chrome_fr,
  ...clock_fr,
  ...common_fr,
  ...crew_fr,
  ...engage_fr,
  ...events_fr,
  ...expenses_fr,
  ...forms_fr,
  ...give_fr,
  ...learn_fr,
  ...payflex_fr,
  ...portal_fr,
  ...portal2_fr,
  ...property_fr,
  ...scheduling_fr,
  ...shop_fr,
  ...widget_fr,
  ...visit_fr,
};
