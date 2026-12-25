import { vi } from "vitest";
import { mockEnv, startMockServices } from "@/scripts/mock-services.mjs";

export type MockServices = Awaited<ReturnType<typeof startMockServices>>;

/**
 * Starts the fake Supabase/Resend/Claude and points the app at it. Every request that is not for the
 * fake goes to `external`, which by default throws, so a test can never reach a live service.
 */
export async function useMockServices(
  external: (url: string) => Response | Promise<Response> = (url) => {
    throw new Error(`Unexpected live request: ${url}`);
  }
): Promise<MockServices> {
  const mock = await startMockServices();
  for (const [name, value] of Object.entries(mockEnv(mock.url))) vi.stubEnv(name, value);
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(mock.url) ? realFetch(input, init) : external(url);
  });
  return mock;
}

export function subscriber(email: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `id-${email}`,
    email,
    unsubscribe_token: `token-${email}`,
    subscribed_at: "2026-01-01T00:00:00Z",
    confirmed_at: "2026-01-01T00:00:00Z",
    unsubscribed_at: null,
    last_digest_date: null,
    ...overrides,
  };
}

export function rss(items: { title: string; link: string; date?: string }[]): string {
  const xml = items.map(
    (i) => `<item><title>${i.title}</title><link>${i.link}</link><pubDate>${i.date ?? "Fri, 25 Dec 2026 07:00:00 GMT"}</pubDate></item>`
  );
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>${xml.join("")}</channel></rss>`;
}
