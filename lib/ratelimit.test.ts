import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getClientIp } from "./ratelimit";

const SECRET = "proxy-secret";
const request = (secret?: string) =>
  new Request("http://localhost", {
    headers: {
      "cf-connecting-ip": "203.0.113.7",
      "x-vercel-forwarded-for": "172.64.0.1",
      "x-real-ip": "172.64.0.1",
      ...(secret === undefined ? {} : { "x-cloudflare-proxy-secret": secret }),
    },
  });

beforeEach(() => vi.stubEnv("CLOUDFLARE_PROXY_SECRET", SECRET));
afterEach(() => vi.unstubAllEnvs());

describe("getClientIp", () => {
  it("trusts Cloudflare's visitor IP only with the right secret", () => {
    expect(getClientIp(request(SECRET))).toBe("203.0.113.7");
    expect(getClientIp(request("wrong"))).toBe("172.64.0.1");
    expect(getClientIp(request())).toBe("172.64.0.1");
  });

  it("ignores the header until the secret is configured", () => {
    vi.stubEnv("CLOUDFLARE_PROXY_SECRET", "");
    expect(getClientIp(request(""))).toBe("172.64.0.1");
    expect(getClientIp(request(SECRET))).toBe("172.64.0.1");
  });

  it("works without any proxy headers", () => {
    expect(getClientIp(new Request("http://localhost"))).toBe("anonymous");
  });
});
