import feeds from "./feeds.json";
import { fetchFeed, type Feed, type FeedResult } from "./fetchRss";
import type { Source } from "@/types";

export interface AllSources {
  /** Items from every feed, newest first. */
  sources: Source[];
  /** Feeds that returned nothing, with the reason. */
  failures: { name: string; reason: string }[];
}

/** Fetches every feed in parallel. Never throws: a broken feed ends up in `failures`. */
export async function fetchAllSources(): Promise<AllSources> {
  const results: FeedResult[] = await Promise.all((feeds as Feed[]).map((feed) => fetchFeed(feed)));
  const sources = results
    .flatMap((r) => r.items)
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  const failures = results
    .filter((r) => r.items.length === 0)
    .map((r) => ({ name: r.name, reason: r.error ?? "feed had no items" }));
  return { sources, failures };
}
