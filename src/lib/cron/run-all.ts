/**
 * Run every part of a background step: one that fails never stops the ones after it. The failure is thrown at the
 * end, so a throttled step does not use up its slot and is tried again on the next tick.
 */
export async function runAll<T extends Record<string, () => Promise<unknown>>>(label: string, parts: T): Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const out: Record<string, unknown> = {};
  const failed: string[] = [];
  let first: unknown = null;
  for (const [name, run] of Object.entries(parts)) {
    try {
      out[name] = await run();
    } catch (err) {
      console.error(`[${label}] ${name} failed:`, err);
      failed.push(name);
      first = first ?? err;
    }
  }
  if (failed.length > 0) throw new Error(`${label}: ${failed.join(", ")} failed`, { cause: first });
  return out as { [K in keyof T]: Awaited<ReturnType<T[K]>> };
}
