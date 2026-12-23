/**
 * The few words about a business that AI Studio, the assistant and the post writer read (`business_profile`).
 * Server only. Saving here never changes the setup wizard's other answers, and does not mark setup as done.
 */
import { query, queryOne } from "@/lib/dsql";
import { kindWords } from "@/lib/studio/wording";

export const DETAIL_LIMITS = { description: 2000, kind: 80, area: 120 } as const;

export interface BusinessDetails {
  description: string;
  /** What kind of business, in words ("Hair salon"). */
  kind: string;
  /** Town or area served. */
  area: string;
}

interface Row {
  industry: string | null;
  product_desc: string | null;
  geography: string | null;
}

const read = (dataId: string) => queryOne<Row>(`SELECT industry, product_desc, geography FROM business_profile WHERE user_id = $1`, [dataId]);
const wordsFor = (industry: string | null | undefined) => kindWords({ industry: industry ?? null, businessType: null }) ?? "";

export async function getBusinessDetails(dataId: string): Promise<BusinessDetails> {
  const row = await read(dataId);
  return { description: row?.product_desc ?? "", kind: wordsFor(row?.industry), area: row?.geography ?? "" };
}

export async function saveBusinessDetails(dataId: string, workspaceName: string, next: BusinessDetails): Promise<void> {
  const before = await read(dataId);
  // Setup saves a short code. Left as it was on screen, the code stays.
  const industry = before?.industry && next.kind === wordsFor(before.industry) ? before.industry : next.kind;
  await query(
    `INSERT INTO business_profile (user_id, company_name, industry, stage, team_size, geography, product_desc, completed)
     VALUES ($1, $2, $3, '', '', $4, $5, FALSE)
     ON CONFLICT (user_id) DO UPDATE SET industry = $3, geography = $4, product_desc = $5`,
    [dataId, workspaceName, industry, next.area, next.description]
  );
}
