import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { subscriber, useMockServices, type MockServices } from "@/lib/test-utils";
import type { POST as SubscribePost } from "./subscribe/route";
import type { POST as TokenPost } from "./confirm/route";

type LimitResult = { success: boolean; reason?: string };
const limit = vi.hoisted(() => vi.fn<() => Promise<LimitResult>>());
vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class {
    static slidingWindow() {}
    limit = limit;
  },
}));

let mock: MockServices;
let subscribe: typeof SubscribePost;
let confirm: typeof TokenPost;
let unsubscribe: typeof TokenPost;

const rows = () => mock.state.tables.email_subscribers as ReturnType<typeof subscriber>[];
const setRows = (...r: ReturnType<typeof subscriber>[]) => void (mock.state.tables.email_subscribers = r as never[]);
const signUp = (body: unknown) =>
  subscribe(new NextRequest("http://localhost/api/subscribe", { method: "POST", body: JSON.stringify(body) }));
const withToken = (token: string) => new Request(`http://localhost/api/x?token=${encodeURIComponent(token)}`, { method: "POST" });

beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mock = await useMockServices();
  // The limiter only exists when these are set at import time; the class itself is mocked above.
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "http://127.0.0.1:1");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "x");
  ({ POST: subscribe } = await import("./subscribe/route"));
  ({ POST: confirm } = await import("./confirm/route"));
  ({ POST: unsubscribe } = await import("./unsubscribe/route"));
});
afterAll(() => mock.close());
beforeEach(() => {
  limit.mockReset().mockResolvedValue({ success: true });
  mock.state.emails.length = 0;
  setRows();
});

describe("signup", () => {
  it("adds a new address as pending and emails a confirmation link", async () => {
    const response = await signUp({ email: " New@Example.com " });
    expect(await response.json()).toEqual({ message: "check_email" });
    expect(rows()[0]).toMatchObject({ email: "new@example.com", confirmed_at: null });
    expect(mock.state.emails[0].html).toContain(`/api/confirm?token=${rows()[0].unsubscribe_token}`);
  });

  it("resends the same link to a pending address", async () => {
    setRows(subscriber("p@example.com", { confirmed_at: null, unsubscribe_token: "same" }));
    await signUp({ email: "p@example.com" });
    expect(rows()).toHaveLength(1);
    expect(mock.state.emails[0].html).toContain("token=same");
  });

  it("answers the same for an active address but sends nothing", async () => {
    setRows(subscriber("a@example.com"));
    expect(await (await signUp({ email: "a@example.com" })).json()).toEqual({ message: "check_email" });
    expect(mock.state.emails).toEqual([]);
  });

  it("starts over with a new token for an unsubscribed address", async () => {
    setRows(subscriber("u@example.com", { unsubscribed_at: "2026-02-01", unsubscribe_token: "old" }));
    await signUp({ email: "u@example.com" });
    expect(rows()[0]).toMatchObject({ unsubscribed_at: null, confirmed_at: null });
    expect(rows()[0].unsubscribe_token).not.toBe("old");
    expect(mock.state.emails).toHaveLength(1);
  });

  it("rejects invalid input and rate-limited callers", async () => {
    expect((await signUp({ email: "nope" })).status).toBe(400);
    limit.mockResolvedValue({ success: false });
    expect((await signUp({ email: "a@example.com" })).status).toBe(429);
  });
});

describe("Redis outage", () => {
  const outages: [string, () => void][] = [
    ["an error", () => limit.mockRejectedValue(new Error("redis down"))],
    // The real library answers success: true after its own timeout.
    ["a timeout", () => limit.mockResolvedValue({ success: true, reason: "timeout" })],
  ];

  it.each(outages)("signup stays closed with a clean error on %s", async (_name, breakRedis) => {
    breakRedis();
    const response = await signUp({ email: "new@example.com" });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "server_error" });
    expect(rows()).toEqual([]);
    expect(mock.state.emails).toEqual([]);
  });

  it.each(outages)("confirm and unsubscribe keep working on %s", async (_name, breakRedis) => {
    breakRedis();
    setRows(subscriber("p@example.com", { confirmed_at: null, unsubscribe_token: "t" }));
    expect(await (await confirm(withToken("t"))).text()).toContain("You're in.");
    expect(rows()[0].confirmed_at).not.toBeNull();
    expect(await (await unsubscribe(withToken("t"))).text()).toContain("You're unsubscribed.");
    expect(rows()[0].unsubscribed_at).not.toBeNull();
  });
});
