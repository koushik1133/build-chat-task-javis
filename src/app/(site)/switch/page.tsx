import { pageMeta } from "@/components/site/meta";
import { FinalCall, PageHead } from "@/components/site/ui";

export const metadata = pageMeta("Moving over", "How to move from spreadsheets and separate apps to KernelHub at your own pace.", "/switch");

const STEPS: [string, string, string][] = [
  ["Look around first", "Load sample data, try a customer from start to finish, then clear it in one click.", "Nothing of yours has moved yet."],
  ["Bring your customers", "Upload a spreadsheet. We suggest the columns, show a trial run and skip repeats.", "Your old file stays as it is."],
  ["Run one thing beside your old way", "Pick messages, bookings or invoices and use it for a week.", "You can stop without losing anything."],
  ["Invite your team", "Give each person only the pages they need. Field staff just open a link.", "Roles can change at any time."],
  ["Turn off what you no longer need", "When a service has earned it, cancel the old one.", "Export everything from KernelHub whenever you like."],
];

export default function SwitchPage() {
  return (
    <>
      <PageHead title="Move over without the dread" lead="You do not have to switch everything in a weekend. Most people should not." />
      <ol className="kh-wrap divide-y divide-[color:var(--line)] border-y border-[color:var(--line)]">
        {STEPS.map(([t, d, safe], n) => <li key={t} className="grid gap-3 py-8 md:grid-cols-[4rem_1fr_18rem] md:gap-8"><span className="text-3xl font-semibold text-[color:var(--thread-ink)]">{n + 1}</span><span><span className="block text-2xl font-semibold">{t}</span><span className="mt-2 block text-lg text-[color:var(--ink-soft)]">{d}</span></span><span className="self-center rounded-xl bg-[color:var(--lake-wash)] px-4 py-3 text-base font-medium">{safe}</span></li>)}
      </ol>
      <FinalCall title="Start with step one" lead="It takes a few minutes and changes nothing you use today." />
    </>
  );
}
