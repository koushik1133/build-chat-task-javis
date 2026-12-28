import { NextRequest, NextResponse } from "next/server";
import { authorizeTwilioRequest, processInbound } from "@/lib/twilio-webhook";
import { markCallHelped } from "@/lib/sales/missed-call";
import { FALLBACK_REPLY } from "@/lib/receptionist/inbound-agent";
import { MAX_VOICE_TURNS, gatherSpeech, parseTurn, sayAndHangup, twimlResponse } from "@/lib/receptionist/voice";

/**
 * Twilio Voice: one conversational turn. Receives the caller's transcribed
 * speech, answers through the receptionist and re-gathers until the turn cap.
 */
export async function POST(req: NextRequest) {
  try {
    const params = new URLSearchParams(await req.text());
    const toNumber = params.get("To") ?? "";
    const fromNumber = params.get("From") ?? "";
    const speech = (params.get("SpeechResult") ?? "").trim();

    if (!toNumber || !fromNumber) return twimlResponse(sayAndHangup("Goodbye."));

    const auth = await authorizeTwilioRequest(req, params, toNumber, () =>
      twimlResponse(sayAndHangup("Sorry, this number is not in service. Goodbye."))
    );
    if (auth instanceof NextResponse) return auth;

    const turn = parseTurn(req.url);

    if (!speech) {
      return twimlResponse(
        turn >= MAX_VOICE_TURNS
          ? sayAndHangup("Goodbye.")
          : gatherSpeech("Sorry, I didn't catch that. Could you say that again?", turn + 1)
      );
    }

    const { result } = await processInbound({
      userId: auth.user_id,
      channel: "voice",
      fromNumber,
      text: speech,
    });

    // A canned "someone will call you" is not help: those callers still get the text.
    if (result.autoSend) await markCallHelped(auth.user_id, params.get("CallSid") ?? "").catch((err) => console.error("[voice] call not updated:", err));

    // A reply held for approval (automatic replies are off, or the safety check stopped it) is never read out.
    const spoken = result.autoSend ? result.reply : FALLBACK_REPLY;
    if (turn >= MAX_VOICE_TURNS) {
      return twimlResponse(sayAndHangup(`${spoken} Goodbye.`));
    }
    return twimlResponse(gatherSpeech(spoken, turn + 1));
  } catch (err) {
    console.error("[voice] turn error:", err);
    return twimlResponse(sayAndHangup("Sorry, something went wrong. Goodbye."));
  }
}
