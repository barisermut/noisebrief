import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchFeed, type Feed } from "./fetchRss";
import { rss } from "./test-utils";

const feed: Feed = { name: "Test Feed", domain: "example.com", url: "https://feed.example.com/rss" };
const withFallback: Feed = { ...feed, fallbackUrl: "https://backup.example.com/rss" };
const good = () => new Response(rss([{ title: "Story", link: "https://example.com/1" }]));
const status = (code: number, headers?: HeadersInit) => () => new Response("", { status: code, headers });

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
let errorLog: ReturnType<typeof vi.spyOn>;

function respond(...replies: (() => Response)[]) {
  for (const reply of replies) fetchMock.mockImplementationOnce(async () => reply());
}

/** Runs all waits instantly while keeping Date.now() consistent with them. */
async function run(target: Feed, budgetMs?: number) {
  const promise = fetchFeed(target, budgetMs);
  await vi.runAllTimersAsync();
  return promise;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fetchMock.mockReset();
  errorLog.mockRestore();
});

describe("fetchFeed", () => {
  it("returns items, newest first, and drops unsafe links", async () => {
    respond(
      () =>
        new Response(
          rss([
            { title: "Old", link: "https://example.com/old", date: "Thu, 24 Dec 2026 07:00:00 GMT" },
            { title: "New &amp;amp; shiny", link: "https://example.com/new" },
            { title: "Bad", link: "javascript:alert(1)" },
          ])
        )
    );
    const result = await run(feed);
    expect(result.error).toBeNull();
    expect(result.items.map((i) => i.title)).toEqual(["New & shiny", "Old"]);
    expect(result.items[0]).toMatchObject({ sourceName: "Test Feed", domain: "example.com" });
  });

  it("does not retry a 404, and logs it in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    respond(status(404));
    const result = await run(feed);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ items: [], error: "feed.example.com: HTTP 404" });
    expect(errorLog.mock.calls.flat().join()).toMatch(/Test Feed.*HTTP 404/);
  });

  it("treats Reddit's real shutdown response as a failure, without retrying", async () => {
    const body = fs.readFileSync(path.join(__dirname, "__fixtures__/reddit-not-found.atom"), "utf8");
    respond(() => new Response(body, { status: 404, headers: { "x-ratelimit-reset": "26" } }));
    const result = await run(feed);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.error).toContain("HTTP 404");
  });

  it("retries a 5xx once and recovers", async () => {
    respond(status(503), good);
    expect((await run(feed)).items).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a timeout once, then reports it", async () => {
    fetchMock.mockImplementation(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    expect((await run(feed)).error).toBe("feed.example.com: timeout");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("waits after a 429 only when the reset time fits the budget", async () => {
    respond(status(429, { "retry-after": "5" }), good);
    expect((await run(feed)).items).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockReset();
    respond(status(429, { "x-ratelimit-reset": "55" }));
    expect((await run(feed)).error).toBe("feed.example.com: HTTP 429");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry a 429 without a reset time", async () => {
    respond(status(429));
    await run(feed);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports an empty feed and an invalid feed", async () => {
    respond(() => new Response(rss([])));
    expect((await run(feed)).error).toBe("feed.example.com: feed had no items");
    respond(() => new Response("<html>not a feed"));
    expect((await run(feed)).error).toMatch(/invalid feed/);
  });

  it("uses the fallback URL when the main one keeps failing", async () => {
    respond(status(502), status(502), good);
    const result = await run(withFallback);
    expect(result.items).toHaveLength(1);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([feed.url, feed.url, withFallback.fallbackUrl]);
  });

  it("goes straight to the fallback instead of sitting out a rate limit", async () => {
    respond(status(429, { "retry-after": "10" }), good);
    expect((await run(withFallback)).items).toHaveLength(1);
    expect(fetchMock.mock.calls[1][0]).toBe(withFallback.fallbackUrl);
  });

  it("starts nothing once the budget is used up", async () => {
    fetchMock.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 8_000);
      return new Response("", { status: 503 });
    });
    await run(withFallback, 9_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
