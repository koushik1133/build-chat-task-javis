import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { StaffDonationSchema, recordStaffDonation } from "@/lib/fundraising/donations";
import { DONATION_METHODS, DONATION_STATUSES, type DonationMethod, type DonationStatus } from "@/lib/fundraising/pure";
import { listDonations } from "@/lib/fundraising/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isDate = (v: string | null) => (v && !Number.isNaN(new Date(v).getTime()) ? new Date(v).toISOString() : null);

/** GET /api/fundraising/donations?status=&campaign_id=&fund_id=&contact_id=&method=&recurring=true|false&from=&to=&q=&cursor=&limit= */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const url = new URL(req.url);
    const sp = url.searchParams;
    const list = parseListParams(url, { limit: 50 });
    if (list.badCursor) return NextResponse.json({ error: "invalid_cursor" }, { status: 400 });
    const status = sp.get("status");
    if (status && !(DONATION_STATUSES as readonly string[]).includes(status)) return NextResponse.json({ error: "invalid_status" }, { status: 400 });
    const method = sp.get("method");
    if (method && !(DONATION_METHODS as readonly string[]).includes(method)) return NextResponse.json({ error: "invalid_method" }, { status: 400 });
    const recurring = sp.get("recurring");
    const rows = await listDonations(scope.dataId, {
      status: (status as DonationStatus | null) || null,
      campaignId: sp.get("campaign_id"),
      fundId: sp.get("fund_id"),
      contactId: sp.get("contact_id"),
      pageId: sp.get("page_id"),
      method: (method as DonationMethod | null) || null,
      recurring: recurring === "true" ? true : recurring === "false" ? false : null,
      from: isDate(sp.get("from")),
      to: isDate(sp.get("to")),
      q: list.q,
      cursor: list.cursor,
      limit: list.limit + 1,
    });
    const pg = page(rows, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ donations: pg.data, next_cursor: pg.next_cursor });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.donations.GET");
  }
}

/** POST /api/fundraising/donations — record an offline gift (cash, cheque, bank transfer…). */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, StaffDonationSchema);
    if (!body.ok) return body.res;
    const donation = await recordStaffDonation(scope.dataId, body.data);
    await recordAudit(scope, { action: "fund_donation.record", entity: "fund_donation", entityId: donation.id, after: { amount_minor: donation.amount_minor, currency: donation.currency, method: donation.method, contact_id: donation.contact_id }, req });
    return NextResponse.json({ donation }, { status: 201 });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.donations.POST");
  }
}
