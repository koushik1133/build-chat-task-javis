import { z } from "zod";

/** True when the text has the shape of a database id. Postgres raises an error (a 500) for anything else in an id column. */
export function isUuid(v: unknown): v is string {
  return z.guid().safeParse(v).success;
}
