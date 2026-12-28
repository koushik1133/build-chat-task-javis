/** Small text helpers shared by the composer, the chat rules and the renderer. Pure and client-safe. */

/** A full stop after one of these does not end a sentence ("St. Mary's", "Est. 1990", "e.g. this"). */
const ABBREVIATION = /(?:^|[\s(])(?:st|dr|mr|mrs|ms|mx|prof|rev|sr|jr|mt|est|no|co|ltd|inc|ave|rd|vs|approx|e\.g|i\.e|[a-z])\.$/i;

/**
 * Sentences, in order, with their punctuation. A mark only ends a sentence when a space or the end follows, so prices
 * ("£4.50") and web addresses stay whole. Stray punctuation at the start is dropped.
 */
export function splitSentences(text: string): string[] {
  const flat = text.replace(/\s+/g, " ").replace(/^[\s.!?…]+/, "").trim();
  const out: string[] = [];
  let start = 0;
  for (const m of flat.matchAll(/[.!?…]+["'”’)]?(?= |$)|[。！？।]/g)) {
    const end = (m.index ?? 0) + m[0].length;
    if (m[0] === "." && ABBREVIATION.test(flat.slice(start, end))) continue;
    out.push(flat.slice(start, end).trim());
    start = end;
  }
  const rest = flat.slice(start).trim();
  if (rest) out.push(rest);
  return out.filter(Boolean);
}
