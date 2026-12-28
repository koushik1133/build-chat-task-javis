import { z } from "zod";

/**
 * Every field of a form made optional, for a request that changes part of a saved record. A field that was left out stays
 * out. Zod's own `.partial()` fills it with the form's default instead, which would reset what was saved.
 */
export function partialOf<S extends z.ZodObject>(schema: S): ReturnType<S["partial"]> {
  // `undefined` is tried first, so a missing field never reaches the default behind it.
  const shape = Object.fromEntries(Object.entries(schema.shape).map(([key, field]) => [key, z.union([z.undefined(), field as z.ZodType]).optional()]));
  const partial = z.object(shape);
  const { catchall } = schema.def;
  return (catchall ? partial.catchall(catchall) : partial) as unknown as ReturnType<S["partial"]>;
}
