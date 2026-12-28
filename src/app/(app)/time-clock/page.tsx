import { getServerSession } from "@/lib/supabase/server";
import { resolveDataId } from "@/lib/auth/session-scope";
import { getMessages, type Messages } from "@/lib/i18n";
import { getRequestLocale } from "@/lib/i18n/server";
import { orgTimezone } from "@/lib/calendar/booking";
import { TimeClockPage } from "@/components/timeclock/time-clock-page";

export const dynamic = "force-dynamic";

/** The clock panel is shared with the public screens, so its strings live in the public catalog: send only those. */
export default async function Page() {
  const session = await getServerSession();
  const dataId = session ? await resolveDataId(session.user.id) : null;
  const locale = await getRequestLocale(dataId ?? undefined);
  const all = getMessages(locale, "public") as Record<string, string | undefined>;
  const messages = Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith("public.clock.") || k === "public.common.tooManyRequests")) as Messages;
  const timezone = dataId ? await orgTimezone(dataId).catch(() => "UTC") : "UTC";
  return <TimeClockPage locale={locale} messages={messages} timezone={timezone} />;
}
