import { NextResponse } from "next/server";
import { sendOwnerAlert } from "@/lib/alert";
import { isCronAuthorized } from "@/lib/auth";
import { digestProblem, runDigest } from "@/lib/runDigest";

export const maxDuration = 60;
/** Stop starting batches here: the last batch (with one retry) and the alert still have to fit. */
const DIGEST_DEADLINE_MS = 25_000;

/** Manual re-run of the digest only. Subscribers who already got today's digest are skipped. */
export async function GET(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await runDigest(Date.now() + DIGEST_DEADLINE_MS);
    const problem = digestProblem(result);
    if (problem) await sendOwnerAlert([problem]);
    const { ok, sent, skipped, failed, deferred, reason } = result;
    return NextResponse.json({ ok, sent, skipped, failed, deferred, reason }, { status: ok ? 200 : 500 });
  } catch (err) {
    console.error("Digest cron error", err);
    await sendOwnerAlert(["Digest crashed; see the Vercel logs"]);
    return NextResponse.json({ ok: false, error: "internal_error" }, { status: 500 });
  }
}
