import { NextResponse, type NextRequest } from "next/server";
import { handleCallStatus, markCallHelped, noteInboundCall } from "@/lib/sales/missed-call";
import { authorizeTwilioRequest } from "@/lib/twilio-webhook";

export const runtime = "nodejs";

const empty = () => new NextResponse(null, { status: 204 });

/**
 * Twilio Voice: call status changes for inbound calls. Set it as the number's
 * "call status changes" address. A call nobody helped gets one text back.
 * Signed like the other voice webhooks; unknown numbers get the same empty answer.
 */
export async function POST(req: NextRequest) {
  try {
    const params = new URLSearchParams(await req.text());
    const to = params.get("To") ?? "";
    if (!to) return empty();
    const auth = await authorizeTwilioRequest(req, params, to, empty);
    if (auth instanceof NextResponse) return auth;
    const direction = (params.get("Direction") ?? "inbound").toLowerCase();
    if (direction !== "inbound") return empty();
    const sid = params.get("CallSid") ?? "";
    const status = params.get("CallStatus") ?? "";
    const from = params.get("From") ?? "";
    await noteInboundCall(auth.user_id, { sid, from, to });
    // Forwarded to a person who picked up: that is help.
    if ((params.get("DialCallStatus") ?? "").toLowerCase() === "completed") await markCallHelped(auth.user_id, sid);
    await handleCallStatus(auth.user_id, { sid, from, to, status });
    return empty();
  } catch (err) {
    console.error("[voice] status error:", err);
    return empty();
  }
}
