import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { sendOwnerAlert } from "@/lib/alert";
import { isCronAuthorized } from "@/lib/auth";
import { isPublishableBrief } from "@/lib/brief-guard";
import { fetchAllSources } from "@/lib/fetchAllSources";
import { generateDailySummary } from "@/lib/claude";
import { getSupabaseAdmin } from "@/lib/supabase";
import { digestProblem, runDigest } from "@/lib/runDigest";
import { getTodayDateString } from "@/lib/date";
import type { Source } from "@/types";
import type { Json } from "@/types/supabase";

export const maxDuration = 300;
/**
 * Stop starting digest batches here. Feeds take at most ~25s and Claude ~100s (lib/claude.ts); what
 * follows the deadline is the last batch (with one retry) and the owner alert.
 */
const DIGEST_DEADLINE_MS = 250_000;

/** Extract URLs from yesterday's brief sources for deduplication. */
async function getYesterdayBriefUrls(): Promise<Set<string>> {
  const yesterdayDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const { data } = await getSupabaseAdmin()
    .from("daily_briefs")
    .select("sources")
    .eq("date", yesterdayDate)
    .maybeSingle();
  if (!data?.sources || !Array.isArray(data.sources)) return new Set();
  const urls = new Set<string>();
  for (const s of data.sources as Array<{ url?: string }>) {
    if (typeof s?.url === "string") urls.add(s.url);
  }
  return urls;
}

/** Drops stories already used yesterday, unless that would leave nothing. */
function removeYesterdaysStories(sources: Source[], yesterdayUrls: Set<string>): Source[] {
  const fresh = sources.filter((s) => !yesterdayUrls.has(s.url));
  for (const name of new Set(sources.map((s) => s.sourceName))) {
    const fetched = sources.filter((s) => s.sourceName === name).length;
    const kept = fresh.filter((s) => s.sourceName === name).length;
    console.info(`[sources] ${name}: ${fetched} fetched, ${fetched - kept} removed as yesterday's duplicates`);
  }
  if (fresh.length > 0) return fresh;
  console.warn("[sources] everything was in yesterday's brief; using the full list");
  return sources;
}

interface Outcome {
  status: number;
  body: Record<string, unknown>;
}

/** The whole daily run. Anything the owner should know about is added to `problems`. */
async function runDaily(startedAt: number, problems: string[]): Promise<Outcome> {
  const fail = (error: string, status = 500): Outcome => {
    problems.push(error);
    return { status, body: { ok: false, error } };
  };

  const [{ sources, failures }, yesterdayUrls] = await Promise.all([
    fetchAllSources(),
    getYesterdayBriefUrls().catch(() => new Set<string>()),
  ]);
  problems.push(...failures.map((f) => `${f.name}: no items fetched (${f.reason})`));
  if (sources.length === 0) return fail("No sources fetched", 502);

  let brief: Awaited<ReturnType<typeof generateDailySummary>>;
  try {
    brief = await generateDailySummary(removeYesterdaysStories(sources, yesterdayUrls));
  } catch (err) {
    console.error("Cron error after Claude API call", err);
    return fail(`Brief generation failed: ${err instanceof Error ? err.message : "unknown error"}`);
  }
  const { title, summary, paragraphs, usedSources } = brief;
  if (!isPublishableBrief(title, paragraphs)) return fail("Generated brief failed the publish guard");

  const today = getTodayDateString();
  const { error: upsertError } = await getSupabaseAdmin()
    .from("daily_briefs")
    .upsert(
      { date: today, title, summary, paragraphs: paragraphs as unknown as Json, sources: usedSources as unknown as Json },
      { onConflict: "date" }
    );
  if (upsertError) {
    console.error("Supabase upsert error", upsertError);
    return fail(`Brief storage failed: ${upsertError.message}`);
  }

  // Publish the new brief right away instead of waiting for the ISR window.
  revalidatePath("/");
  revalidatePath("/brief/[date]", "page");
  revalidatePath("/sitemap.xml");

  // Run the digest immediately after the brief so the order is guaranteed (Vercel Hobby cron window).
  const digestResult = await runDigest(startedAt + DIGEST_DEADLINE_MS);
  const problem = digestProblem(digestResult);
  if (problem) problems.push(problem);
  const { ok, sent, skipped, failed, deferred, reason } = digestResult;

  return {
    status: ok ? 200 : 500,
    body: {
      ok,
      date: today,
      summaryLength: summary.length,
      sourcesCount: usedSources.length,
      failedSources: failures.map((f) => f.name),
      digest: { sent, skipped, failed, deferred, reason },
    },
  };
}

export async function GET(request: Request) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const problems: string[] = [];
  let outcome: Outcome;
  try {
    outcome = await runDaily(Date.now(), problems);
  } catch (err) {
    console.error("Cron error", err);
    problems.push("Daily run crashed; see the Vercel logs");
    outcome = { status: 500, body: { ok: false, error: "Internal server error" } };
  }
  await sendOwnerAlert(problems);
  return NextResponse.json(outcome.body, { status: outcome.status });
}
