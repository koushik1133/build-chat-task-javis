import { z } from "zod";

const STANDARD = z.regexes.datetime({ offset: true });
/** Date and time, then seconds (may be left out), then Z or an offset whose colon may be left out. */
const SPELLING = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/** The same moment written the standard way: `…T10:00Z` becomes `…T10:00:00Z`, and `+0530` becomes `+05:30`. */
function standardSpelling(value: string): string {
  const m = SPELLING.exec(value);
  if (!m) return value;
  const zone = m[3].length === 5 ? `${m[3].slice(0, 3)}:${m[3].slice(3)}` : m[3];
  const standard = `${m[1]}${m[2] ?? ":00"}${zone}`;
  return STANDARD.test(standard) ? standard : value;
}

/**
 * A moment in time with its zone. Zod 4 alone refuses a time without seconds and an offset without a colon, which API
 * clients and AI models do send; both are accepted here and rewritten, so the rest of the app sees one spelling. A date
 * that does not exist (30 February) is still refused.
 */
export const Timestamp = z.string().overwrite(standardSpelling).datetime({ offset: true });
