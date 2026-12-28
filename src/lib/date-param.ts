/** A date or time from the address, as typed, or null when no calendar has it. The database refuses those with an error. */
export function dateOrNull(raw: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].{2,24})?$/.exec(raw ?? "");
  if (!m || m[1] === "0000" || Number.isNaN(Date.parse(raw!))) return null;
  const day = new Date(`${m[1]}-${m[2]}-01T00:00:00Z`);
  day.setUTCDate(Number(m[3]));
  return day.getUTCMonth() + 1 === Number(m[2]) ? raw! : null;
}
