import Parser from "rss-parser";
import type { Source } from "@/types";

const parser = new Parser();

const USER_AGENT = "Noisebrief/1.0";
const MAX_ITEMS = 10;
/** Everything one feed may take: attempts, waits and the fallback URL together. */
const FEED_BUDGET_MS = 25_000;
const ATTEMPT_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 1_000;
const ATTEMPTS_PER_URL = 2;
/** Not worth starting a request with less time than this left. */
const MIN_ATTEMPT_MS = 2_000;

export interface Feed {
  name: string;
  domain: string;
  url: string;
  /** Tried when `url` returns nothing. */
  fallbackUrl?: string;
}

export interface FeedResult {
  name: string;
  items: Source[];
  /** Why there are no items; null on success. */
  error: string | null;
}

/** Only plain web links: blocks javascript:, data: and other schemes from feed items. */
function isHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&#8217;/g, "'")
    .replace(/&#8216;/g, "'")
    .replace(/&#8220;/g, '"')
    .replace(/&#8221;/g, '"')
    .replace(/&#8211;/g, "-")
    .replace(/&#8212;/g, "-")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'");
}

/** `retryAfterMs` is null when trying the same URL again would not help. */
class FeedError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number | null
  ) {
    super(message);
  }
}

/** Wait requested by a 429 response, or null when the server doesn't say. */
function rateLimitWaitMs(headers: Headers): number | null {
  const value = headers.get("retry-after") ?? headers.get("x-ratelimit-reset");
  if (!value) return null;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(ms, RETRY_DELAY_MS) : null;
}

async function fetchXml(url: string, timeoutMs: number): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      next: { revalidate: 0 },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return await response.text();
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    throw new FeedError(timedOut ? "timeout" : `network error: ${describe(err)}`, RETRY_DELAY_MS);
  }
  const { status } = response;
  if (status === 429) throw new FeedError("HTTP 429", rateLimitWaitMs(response.headers));
  throw new FeedError(`HTTP ${status}`, status >= 500 ? RETRY_DELAY_MS : null);
}

function describe(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return err.cause instanceof Error ? `${err.message} (${err.cause.message})` : err.message;
}

async function parseItems(xml: string, feed: Feed): Promise<Source[]> {
  const { items } = await parser.parseString(xml);
  return items
    .flatMap((item) => {
      const url = item.link?.trim() ?? "";
      const title = decodeHtmlEntities(item.title ?? "").trim();
      if (!title || !isHttpUrl(url)) return [];
      const publishedAt = item.isoDate ?? item.pubDate ?? new Date().toISOString();
      return [{ title, url, sourceName: feed.name, domain: feed.domain, publishedAt }];
    })
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime())
    .slice(0, MAX_ITEMS);
}

/**
 * Fetches one feed. Temporary failures are retried once, then the fallback URL (if any) is tried,
 * all within `budgetMs`. Never throws, and logs every failed attempt.
 */
export async function fetchFeed(feed: Feed, budgetMs: number = FEED_BUDGET_MS): Promise<FeedResult> {
  const deadline = Date.now() + budgetMs;
  const errors: string[] = [];

  const urls = feed.fallbackUrl ? [feed.url, feed.fallbackUrl] : [feed.url];
  for (const url of urls) {
    const isLastUrl = url === urls[urls.length - 1];
    const { host } = new URL(url);
    for (let attempt = 1; attempt <= ATTEMPTS_PER_URL; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining < MIN_ATTEMPT_MS) break;

      let retryAfterMs: number | null = null;
      try {
        const items = await parseItems(await fetchXml(url, Math.min(ATTEMPT_TIMEOUT_MS, remaining)), feed);
        if (items.length > 0) return { name: feed.name, items, error: null };
        errors.push(`${host}: feed had no items`);
      } catch (err) {
        errors.push(`${host}: ${err instanceof FeedError ? err.message : `invalid feed: ${describe(err)}`}`);
        if (err instanceof FeedError) retryAfterMs = err.retryAfterMs;
      }
      console.error(`[feed] ${feed.name} attempt ${attempt} failed: ${errors[errors.length - 1]}`);

      if (attempt === ATTEMPTS_PER_URL || retryAfterMs === null) break;
      // A long rate-limit wait would eat the time of a fallback that works right now.
      if (!isLastUrl && retryAfterMs > RETRY_DELAY_MS) break;
      if (Date.now() + retryAfterMs + MIN_ATTEMPT_MS > deadline) break;
      const waitMs = retryAfterMs;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  return { name: feed.name, items: [], error: [...new Set(errors)].join("; ") };
}
