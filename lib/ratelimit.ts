import { Ratelimit, type Duration } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { secretMatches } from "@/lib/auth";

const url = process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN;
const redis = url && token ? new Redis({ url, token }) : null;

if (!redis) {
  console.error("Rate limiting disabled: UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN is missing");
}

function limiter(requests: number, window: Duration, prefix: string): Ratelimit | null {
  if (!redis) return null;
  return new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(requests, window),
    prefix: `@upstash/ratelimit:${prefix}`,
    analytics: false,
  });
}

export const subscribeRatelimiter = limiter(3, "1 h", "subscribe");
export const unsubscribeRatelimiter = limiter(50, "1 m", "unsubscribe");

/**
 * Returns true when the request is allowed (or rate limiting is not configured).
 * Throws when Redis is unreachable, unless `failOpen` is set.
 */
export async function allowRequest(
  rl: Ratelimit | null,
  request: Request,
  { failOpen = false } = {}
): Promise<boolean> {
  if (!rl) return true;
  try {
    const { success, reason } = await rl.limit(getClientIp(request));
    // On a slow Redis the library gives up and answers success; treat that as the outage it is.
    if (reason === "timeout") throw new Error("Rate limiter timed out");
    return success;
  } catch (err) {
    if (!failOpen) throw err;
    console.error("Rate limiter unavailable; letting the request through", err);
    return true;
  }
}

/**
 * Visitor IP. Cloudflare sits in front of Vercel, so Vercel only sees Cloudflare's address; the real
 * one is in cf-connecting-ip. Anyone calling Vercel directly could forge that header, so it only
 * counts together with the secret that a Cloudflare Transform Rule adds.
 */
export function getClientIp(request: Request): string {
  const { headers } = request;
  if (secretMatches(headers.get("x-cloudflare-proxy-secret") ?? "", process.env.CLOUDFLARE_PROXY_SECRET)) {
    const visitorIp = headers.get("cf-connecting-ip")?.trim();
    if (visitorIp) return visitorIp;
  }
  // Set by Vercel itself; callers can't override them.
  const vercelIp = headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  return vercelIp || headers.get("x-real-ip")?.trim() || "anonymous";
}
