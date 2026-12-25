import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleBriefs } from "@/scripts/mock-services.mjs";
import { digestProblem, runDigest } from "./runDigest";
import { subscriber, useMockServices, type MockServices } from "./test-utils";

let mock: MockServices;
const soon = () => Date.now() + 30_000;
const today = () => new Date().toISOString().slice(0, 10);
const recipients = () => mock.state.emails.map((e) => e.to).sort();
const lastDigest = (email: string) =>
  (mock.state.tables.email_subscribers as ReturnType<typeof subscriber>[]).find((s) => s.email === email)?.last_digest_date;

function setSubscribers(...rows: ReturnType<typeof subscriber>[]) {
  mock.state.tables.email_subscribers = rows as never[];
}

beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  mock = await useMockServices();
});
afterAll(() => mock.close());
beforeEach(() => {
  mock.state.emails.length = 0;
  mock.state.brokenTables.clear();
  mock.state.tables.daily_briefs = sampleBriefs() as never[];
});

describe("runDigest", () => {
  it("emails each active subscriber once, however often it runs", async () => {
    setSubscribers(
      subscriber("a@example.com"),
      subscriber("b@example.com", { last_digest_date: "2026-01-02" }),
      subscriber("pending@example.com", { confirmed_at: null }),
      subscriber("gone@example.com", { unsubscribed_at: "2026-02-01" })
    );
    expect(await runDigest(soon())).toMatchObject({ ok: true, sent: 2, skipped: 0, failed: 0 });
    expect(await runDigest(soon())).toMatchObject({ ok: true, sent: 0, skipped: 2, failed: 0 });
    expect(recipients()).toEqual(["a@example.com", "b@example.com"]);
  });

  it("never sends twice when two runs overlap", async () => {
    setSubscribers(...["a", "b", "c", "d", "e", "f", "g"].map((n) => subscriber(`${n}@example.com`)));
    const [one, two] = await Promise.all([runDigest(soon()), runDigest(soon())]);
    expect(one.sent + two.sent).toBe(7);
    expect(recipients()).toHaveLength(7);
    expect(new Set(recipients()).size).toBe(7);
  });

  it("releases the claim after a definite failure, so a re-run retries only that person", async () => {
    setSubscribers(subscriber("ok@example.com"), subscriber("reject@example.com", { last_digest_date: "2026-01-02" }));
    const first = await runDigest(soon());
    expect(first).toMatchObject({ ok: false, sent: 1, failed: 1 });
    expect(digestProblem(first)).toContain("rejected by mock");
    expect(lastDigest("reject@example.com")).toBe("2026-01-02");
    expect(await runDigest(soon())).toMatchObject({ ok: false, sent: 0, skipped: 1, failed: 1 });
    expect(recipients()).toEqual(["ok@example.com"]);
  });

  it("keeps the claim when the outcome is unknown", async () => {
    setSubscribers(subscriber("down@example.com"));
    expect(await runDigest(soon())).toMatchObject({ ok: false, failed: 1 });
    expect(lastDigest("down@example.com")).toBe(today());
    expect(await runDigest(soon())).toMatchObject({ sent: 0, skipped: 1, failed: 0 });
  });

  it("retries a lost response with the same idempotency key, so only one email goes out", async () => {
    setSubscribers(subscriber("flaky@example.com"));
    expect(await runDigest(soon())).toMatchObject({ ok: true, sent: 1 });
    expect(recipients()).toEqual(["flaky@example.com"]);
    expect(mock.state.emails[0].key).toBe(`digest-${today()}-id-flaky@example.com`);
  });

  it("reports people it had no time for and leaves them unclaimed", async () => {
    setSubscribers(subscriber("late@example.com"));
    const result = await runDigest(Date.now() - 1);
    expect(result).toMatchObject({ ok: false, sent: 0, deferred: 1 });
    expect(digestProblem(result)).toContain("not reached");
    expect(lastDigest("late@example.com")).toBeNull();
  });

  it("loads more than one page of subscribers", async () => {
    setSubscribers(...Array.from({ length: 1001 }, (_, i) => subscriber(`s${i}@example.com`, { last_digest_date: today() })));
    expect(await runDigest(soon())).toMatchObject({ ok: true, skipped: 1001 });
  });

  it("gives up quickly when the database stops answering", async () => {
    mock.state.databaseStalled = true;
    const startedAt = Date.now();
    try {
      expect(await runDigest(soon())).toMatchObject({ ok: false, reason: "brief_fetch_error" });
    } finally {
      mock.state.databaseStalled = false;
    }
    expect(Date.now() - startedAt).toBeLessThan(8_000);
  }, 15_000);

  it("says why it could not start", async () => {
    setSubscribers(subscriber("a@example.com"));
    mock.state.tables.daily_briefs = [];
    expect(await runDigest(soon())).toMatchObject({ ok: false, reason: "no_brief_today" });
    mock.state.tables.daily_briefs = sampleBriefs() as never[];
    mock.state.brokenTables.add("email_subscribers");
    expect(await runDigest(soon())).toMatchObject({ ok: false, reason: "subscriber_fetch_error" });
    expect(recipients()).toEqual([]);
  });
});
