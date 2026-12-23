import type { PublicMessages } from "./en";
import { booking_ja } from "./tr/booking.ja";
import { careers_ja } from "./tr/careers.ja";
import { chrome_ja } from "./tr/chrome.ja";
import { clock_ja } from "./tr/clock.ja";
import { common_ja } from "./tr/common.ja";
import { crew_ja } from "./tr/crew.ja";
import { dine_ja } from "./tr/dine.ja";
import { documents_ja } from "./tr/documents.ja";
import { engage_ja } from "./tr/engage.ja";
import { events_ja } from "./tr/events.ja";
import { expenses_ja } from "./tr/expenses.ja";
import { forms_ja } from "./tr/forms.ja";
import { give_ja } from "./tr/give.ja";
import { learn_ja } from "./tr/learn.ja";
import { payflex_ja } from "./tr/payflex.ja";
import { portal_ja } from "./tr/portal.ja";
import { portal2_ja } from "./tr/portal2.ja";
import { property_ja } from "./tr/property.ja";
import { scheduling_ja } from "./tr/scheduling.ja";
import { shop_ja } from "./tr/shop.ja";
import { widget_ja } from "./tr/widget.ja";
import { visit_ja } from "./tr/visit.ja";
import { classpayTr } from "./tr/classpay";

export const ja: Partial<PublicMessages> = { ...classpayTr.ja,
  ...dine_ja,
  ...booking_ja,
  ...careers_ja,
  ...chrome_ja,
  ...clock_ja,
  ...common_ja,
  ...crew_ja,
  ...documents_ja,
  ...engage_ja,
  ...events_ja,
  ...expenses_ja,
  ...forms_ja,
  ...give_ja,
  ...learn_ja,
  ...payflex_ja,
  ...portal_ja,
  ...portal2_ja,
  ...property_ja,
  ...scheduling_ja,
  ...shop_ja,
  ...widget_ja,
  ...visit_ja,
};
