import { NextResponse } from "next/server";
import { hrError, hrScope } from "@/lib/recruiting/http";
import { orgChart } from "@/lib/people/directory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/people/org-chart — reporting tree built from staff manager links. */
export async function GET() {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    return NextResponse.json(await orgChart(s.scope.dataId));
  } catch (err) {
    return hrError(err, "people.org-chart.GET");
  }
}
