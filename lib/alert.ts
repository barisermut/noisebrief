import { EMAIL_FROM, escapeHtml, getResendClient } from "@/lib/email-utils";

const ALERT_TIMEOUT_MS = 5_000;

/** Emails OWNER_EMAIL one short list of problems. Never throws: an alert must not break the brief or digest. */
export async function sendOwnerAlert(problems: string[]): Promise<void> {
  if (problems.length === 0) return;
  console.error(`Cron problems: ${problems.join(" | ")}`);
  try {
    const owner = process.env.OWNER_EMAIL;
    if (!owner) {
      console.error("Owner alert not sent: OWNER_EMAIL is missing");
      return;
    }
    const { error } = await getResendClient().emails.send(
      {
        from: EMAIL_FROM,
        to: [owner],
        subject: `Noisebrief alert: ${problems.length} problem${problems.length === 1 ? "" : "s"} in today's run`,
        html: `<ul>${problems.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`,
      },
      { signal: AbortSignal.timeout(ALERT_TIMEOUT_MS) }
    );
    if (error) console.error("Owner alert failed", error.message);
  } catch (err) {
    console.error("Owner alert failed", err);
  }
}
