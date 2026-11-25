import type { PublicMessages } from "./en";
import { booking_zh } from "./tr/booking.zh";
import { careers_zh } from "./tr/careers.zh";
import { chrome_zh } from "./tr/chrome.zh";
import { common_zh } from "./tr/common.zh";
import { crew_zh } from "./tr/crew.zh";
import { documents_zh } from "./tr/documents.zh";
import { engage_zh } from "./tr/engage.zh";
import { events_zh } from "./tr/events.zh";
import { expenses_zh } from "./tr/expenses.zh";
import { give_zh } from "./tr/give.zh";
import { learn_zh } from "./tr/learn.zh";
import { portal_zh } from "./tr/portal.zh";
import { portal2_zh } from "./tr/portal2.zh";
import { scheduling_zh } from "./tr/scheduling.zh";
import { shop_zh } from "./tr/shop.zh";
import { widget_zh } from "./tr/widget.zh";

export const zh: Partial<PublicMessages> = {
  ...booking_zh,
  ...careers_zh,
  ...chrome_zh,
  ...common_zh,
  ...crew_zh,
  ...documents_zh,
  ...engage_zh,
  ...events_zh,
  ...expenses_zh,
  ...give_zh,
  ...learn_zh,
  ...portal_zh,
  ...portal2_zh,
  ...scheduling_zh,
  ...shop_zh,
  ...widget_zh,
};
