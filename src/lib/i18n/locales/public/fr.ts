import type { PublicMessages } from "./en";
import { documentsFr } from "./documents/fr";
import { booking_fr } from "./tr/booking.fr";
import { careers_fr } from "./tr/careers.fr";
import { chrome_fr } from "./tr/chrome.fr";
import { common_fr } from "./tr/common.fr";
import { crew_fr } from "./tr/crew.fr";
import { engage_fr } from "./tr/engage.fr";
import { events_fr } from "./tr/events.fr";
import { expenses_fr } from "./tr/expenses.fr";
import { give_fr } from "./tr/give.fr";
import { learn_fr } from "./tr/learn.fr";
import { portal_fr } from "./tr/portal.fr";
import { portal2_fr } from "./tr/portal2.fr";
import { scheduling_fr } from "./tr/scheduling.fr";
import { shop_fr } from "./tr/shop.fr";
import { widget_fr } from "./tr/widget.fr";

export const fr: Partial<PublicMessages> = {
  ...documentsFr,
  ...booking_fr,
  ...careers_fr,
  ...chrome_fr,
  ...common_fr,
  ...crew_fr,
  ...engage_fr,
  ...events_fr,
  ...expenses_fr,
  ...give_fr,
  ...learn_fr,
  ...portal_fr,
  ...portal2_fr,
  ...scheduling_fr,
  ...shop_fr,
  ...widget_fr,
};
