import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import feeds from "@/lib/feeds.json";
import { rss, subscriber, useMockServices, type MockServices } from "@/lib/test-utils";
import { sampleBriefs } from "@/scripts/mock-services.mjs";
import { GET as daily } from "./daily/route";
import { GET as digest } from "./digest/route";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let mock: MockServices;
/** Hosts that answer 404 instead of a feed. */
const brokenHosts = new Set<string>();

function serveFeed(url: string): Response {
  const { host } = new URL(url);
  if (brokenHosts.has(host)) return new Response("", { status: 404 });
  return new Response(rss([{ title: `Story from ${host}`, link: `https://${host}/story` }]));
}

const cronRequest = (auth = "Bearer local-test-cron-secret") =>
  new Request("http://localhost/api/cron", { headers: { authorization: auth } });
const alerts = () => mock.state.emails.filter((e) => e.to === "owner@example.com");
const digests = () => mock.state.emails.filter((e) => e.to !== "owner@example.com");

beforeAll(async () => {
  for (const method of ["error", "warn", "info"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  mock = await useMockServices(serveFeed);
});
afterAll(() => mock.close());
beforeEach(() => {
  brokenHosts.clear();
  vi.stubEnv("OWNER_EMAIL", "owner@example.com");
  mock.state.emails.length = 0;
  mock.state.claudeDown = false;
  mock.state.brokenTables.clear();
  mock.state.tables.daily_briefs = [];
  mock.state.tables.email_subscribers = [subscriber("a@example.com")] as never[];
});

describe("cron authorization", () => {
  it.each([
    ["daily", daily],
    ["digest", digest],
  ])("%s rejects a missing or wrong secret, and an unconfigured one", async (_name, route) => {
    expect((await route(cronRequest(""))).status).toBe(401);
    expect((await route(cronRequest("Bearer wrong"))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await route(cronRequest("Bearer "))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "local-test-cron-secret");
    expect(mock.state.emails).toEqual([]);
  });
});

describe("daily cron", () => {
  it("stores the brief, sends the digest and stays quiet when all is well", async () => {
    const response = await daily(cronRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      sourcesCount: feeds.length,
      failedSources: [],
      digest: { sent: 1, skipped: 0, failed: 0 },
    });
    expect(digests()).toHaveLength(1);
    expect(alerts()).toEqual([]);
  });

  it("publishes without a broken feed and names it in one alert", async () => {
    brokenHosts.add("www.wired.com");
    brokenHosts.add("techcrunch.com");
    const body = await (await daily(cronRequest())).json();
    expect(body).toMatchObject({ ok: true, failedSources: ["TechCrunch", "Wired"], digest: { sent: 1 } });
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0].html).toMatch(/TechCrunch: no items fetched \(techcrunch\.com: HTTP 404\).*Wired/);
  });

  it("does not alert when a feed only repeats yesterday's stories", async () => {
    const [, yesterday] = sampleBriefs();
    yesterday.sources = [{ ...yesterday.sources[0], url: "https://www.wired.com/story" }];
    mock.state.tables.daily_briefs = [yesterday] as never[];
    const body = await (await daily(cronRequest())).json();
    expect(body).toMatchObject({ ok: true, sourcesCount: feeds.length - 1, failedSources: [] });
    expect(alerts()).toEqual([]);
  });

  it("is not ok when a digest email fails", async () => {
    mock.state.tables.email_subscribers = [subscriber("a@example.com"), subscriber("reject@example.com")] as never[];
    const response = await daily(cronRequest());
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ ok: false, digest: { sent: 1, skipped: 0, failed: 1 } });
    expect(alerts()[0].html).toContain("1 digest email(s) failed");
  });

  it("alerts when generation or storage fails", async () => {
    mock.state.claudeDown = true;
    expect((await daily(cronRequest())).status).toBe(500);
    expect(alerts()[0].html).toContain("Brief generation failed");

    mock.state.claudeDown = false;
    mock.state.emails.length = 0;
    mock.state.brokenTables.add("daily_briefs");
    expect((await daily(cronRequest())).status).toBe(500);
    expect(alerts()[0].html).toContain("Brief storage failed");
    expect(digests()).toEqual([]);
  });

  it("still publishes and sends when the alert itself fails", async () => {
    brokenHosts.add("www.wired.com");
    vi.stubEnv("OWNER_EMAIL", "reject-owner@example.com");
    expect(await (await daily(cronRequest())).json()).toMatchObject({ ok: true, digest: { sent: 1 } });
    vi.stubEnv("OWNER_EMAIL", "");
    expect((await daily(cronRequest())).status).toBe(200);
  });
});

describe("digest cron", () => {
  it("reports counts and is not ok on failures", async () => {
    mock.state.tables.daily_briefs = sampleBriefs() as never[];
    mock.state.tables.email_subscribers = [subscriber("a@example.com"), subscriber("reject@example.com")] as never[];
    const first = await digest(cronRequest());
    expect(first.status).toBe(500);
    expect(await first.json()).toMatchObject({ ok: false, sent: 1, skipped: 0, failed: 1 });
    expect(alerts()).toHaveLength(1);

    mock.state.tables.email_subscribers.pop();
    const second = await digest(cronRequest());
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ ok: true, sent: 0, skipped: 1, failed: 0 });
  });
});
