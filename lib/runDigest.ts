import { normalizeBriefRowFields } from "@/lib/brief-row";
import { isPublishableBrief } from "@/lib/brief-guard";
import { getTodayDateString } from "@/lib/date";
import { ADMIN_TIMEOUT_MS, getSupabaseAdmin } from "@/lib/supabase";
import { maskEmail } from "@/lib/maskEmail";
import { EmailSendError, sendDigestEmail, type DigestBrief } from "@/lib/resend";
import { normalizeParagraphs } from "@/types/brief";

const PAGE_SIZE = 1000;
/** Resend allows 10 requests per second per team; half of that leaves room for signup emails. */
const BATCH_SIZE = 5;
const BATCH_INTERVAL_MS = 1_000;

type StopReason = "no_brief_today" | "brief_fetch_error" | "invalid_brief" | "subscriber_fetch_error";

export interface DigestResult {
  /** True only when nobody was left without today's digest. */
  ok: boolean;
  sent: number;
  /** Already had today's digest (or another run is sending it), or unsubscribed meanwhile. */
  skipped: number;
  failed: number;
  /** Not reached before the deadline. A re-run of /api/cron/digest picks them up. */
  deferred: number;
  /** Set when the digest could not start at all. */
  reason?: StopReason;
  /** Distinct send errors, for the owner alert. */
  errors: string[];
}

interface Subscriber {
  id: string;
  email: string;
  unsubscribe_token: string;
  last_digest_date: string | null;
}

function stopped(reason: StopReason): DigestResult {
  return { ok: false, sent: 0, skipped: 0, failed: 0, deferred: 0, reason, errors: [] };
}

/** One line for the owner alert, or null when the digest went fine. */
export function digestProblem(result: DigestResult): string | null {
  if (result.ok) return null;
  if (result.reason) return `Digest not sent: ${result.reason}`;
  const parts: string[] = [];
  if (result.failed > 0) parts.push(`${result.failed} digest email(s) failed (${result.errors.join("; ")})`);
  if (result.deferred > 0) parts.push(`${result.deferred} subscriber(s) not reached in time; re-run /api/cron/digest`);
  return parts.join(". ");
}

/** Loads every active subscriber; Supabase returns at most 1000 rows per request. */
async function getActiveSubscribers(): Promise<Subscriber[]> {
  const all: Subscriber[] = [];
  for (;;) {
    const { data, error } = await getSupabaseAdmin()
      .from("email_subscribers")
      .select("id, email, unsubscribe_token, last_digest_date")
      .is("unsubscribed_at", null)
      .not("confirmed_at", "is", null)
      .order("subscribed_at", { ascending: true })
      .order("id", { ascending: true })
      .range(all.length, all.length + PAGE_SIZE - 1)
      .abortSignal(AbortSignal.timeout(ADMIN_TIMEOUT_MS));
    if (error) throw error;
    all.push(...data);
    if (data.length < PAGE_SIZE) return all;
  }
}

/**
 * Marks the subscriber as served for `date`. It is a single conditional UPDATE, so when two runs
 * overlap the database lets only one of them win. Returns false when there was nothing to claim.
 */
async function claim(sub: Subscriber, date: string): Promise<boolean> {
  const { data, error } = await getSupabaseAdmin()
    .from("email_subscribers")
    .update({ last_digest_date: date })
    .eq("id", sub.id)
    .is("unsubscribed_at", null)
    .or(`last_digest_date.is.null,last_digest_date.lt.${date}`)
    .select("id");
  if (error) throw new Error(`claim failed: ${error.message}`);
  return data.length > 0;
}

/** Undoes a claim after a definite failure, so a re-run retries this subscriber. */
async function release(sub: Subscriber, date: string): Promise<void> {
  const { error } = await getSupabaseAdmin()
    .from("email_subscribers")
    .update({ last_digest_date: sub.last_digest_date })
    .eq("id", sub.id)
    .eq("last_digest_date", date);
  if (error) console.error(`Digest claim not released to=${maskEmail(sub.email)}`, error.message);
}

async function sendToSubscriber(sub: Subscriber, brief: DigestBrief): Promise<"sent" | "skipped"> {
  if (!(await claim(sub, brief.date))) return "skipped";
  try {
    await sendDigestEmail(sub.email, brief, sub.unsubscribe_token, `digest-${brief.date}-${sub.id}`);
    return "sent";
  } catch (err) {
    // Unknown outcome: keep the claim. A missed email is better than a duplicate.
    if (!(err instanceof EmailSendError && err.maybeSent)) await release(sub, brief.date);
    throw err;
  }
}

/**
 * Sends today's brief to every active subscriber who hasn't had it yet, so it is safe to run again.
 * Used by the daily cron (after the brief is stored) and by /api/cron/digest for a manual re-run.
 * No new batch starts after `deadline` (epoch ms).
 */
export async function runDigest(deadline: number): Promise<DigestResult> {
  const { data: briefRow, error: briefError } = await getSupabaseAdmin()
    .from("daily_briefs")
    .select("date, title, paragraphs, summary")
    .eq("date", getTodayDateString())
    // Covers the client's automatic retries of reads too, so a stall can't outlast the route.
    .abortSignal(AbortSignal.timeout(ADMIN_TIMEOUT_MS))
    .maybeSingle();

  if (briefError) {
    console.error("Digest brief fetch error", briefError);
    return stopped("brief_fetch_error");
  }
  if (!briefRow) return stopped("no_brief_today");

  const { title, summary, paragraphs: parasField } = normalizeBriefRowFields({
    title: briefRow.title,
    summary: briefRow.summary,
    paragraphs: briefRow.paragraphs,
  });
  let paragraphs = normalizeParagraphs(parasField);
  if (paragraphs.length === 0 && summary.trim()) {
    paragraphs = normalizeParagraphs([summary]);
  }
  if (!isPublishableBrief(title, paragraphs)) {
    console.error("Digest rejected unpublishable brief");
    return stopped("invalid_brief");
  }
  const brief: DigestBrief = {
    title: title ?? "",
    paragraphs,
    date: briefRow.date,
  };

  let subscribers: Subscriber[];
  try {
    subscribers = await getActiveSubscribers();
  } catch (err) {
    console.error("Digest subscriber fetch error", err);
    return stopped("subscriber_fetch_error");
  }

  const pending = subscribers.filter((s) => s.last_digest_date === null || s.last_digest_date < brief.date);
  let sent = 0;
  let skipped = subscribers.length - pending.length;
  let failed = 0;
  let deferred = 0;
  const errors = new Set<string>();

  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    if (Date.now() >= deadline) {
      deferred = pending.length - i;
      break;
    }
    const batchStart = Date.now();
    const results = await Promise.allSettled(
      pending.slice(i, i + BATCH_SIZE).map((sub) => sendToSubscriber(sub, brief))
    );
    for (const result of results) {
      if (result.status === "rejected") {
        failed++;
        errors.add(result.reason instanceof Error ? result.reason.message : String(result.reason));
      } else if (result.value === "sent") sent++;
      else skipped++;
    }
    const waitMs = BATCH_INTERVAL_MS - (Date.now() - batchStart);
    if (waitMs > 0 && i + BATCH_SIZE < pending.length) await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  console.info(`Digest ${brief.date}: sent=${sent} skipped=${skipped} failed=${failed} deferred=${deferred}`);
  return { ok: failed === 0 && deferred === 0, sent, skipped, failed, deferred, errors: [...errors].slice(0, 3) };
}
