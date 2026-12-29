import { z } from "zod";
import { DAY_SHAPE, isCalendarDate } from "@/lib/date-param";

const MESSAGE = "Pick a real date";

/** A calendar day as YYYY-MM-DD, for values that go into a DATE column. */
export const CalendarDate = z.string().regex(DAY_SHAPE, { message: MESSAGE, abort: true }).refine(isCalendarDate, MESSAGE);
